// sTune MTP CLI: JSON over stdin/stdout で go-mtpx を駆動する。
// ビルド: CGO_ENABLED=1 go build -o mtp-cli .
// 前提: brew install libusb pkg-config
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"

	"github.com/ganeshrvel/go-mtpfs/mtp"
	"github.com/ganeshrvel/go-mtpx"
)

// device はプロセス内で共有する MTP セッション。最初のコマンドで遅延初期化し、
// stdin が EOF になったら main で 1 回だけ Dispose する。
var device *mtp.Device

// getDevice は共有デバイスを返す。未初期化なら Initialize する。
// 失敗はキャッシュしない（次のコマンドで再試行する）。
func getDevice() (*mtp.Device, error) {
	if device != nil {
		return device, nil
	}
	dev, err := mtpx.Initialize(mtpx.Init{})
	if err != nil {
		return nil, err
	}
	device = dev
	return device, nil
}

func out(obj interface{}) {
	b, _ := json.Marshal(obj)
	fmt.Println(string(b))
}

func main() {
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req map[string]json.RawMessage
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			out(map[string]string{"error": "invalid json"})
			continue
		}
		cmdRaw, ok := req["cmd"]
		if !ok {
			out(map[string]string{"error": "missing cmd"})
			continue
		}
		var cmd string
		if err := json.Unmarshal(cmdRaw, &cmd); err != nil {
			out(map[string]string{"error": "invalid cmd"})
			continue
		}
		switch cmd {
		case "list_storages":
			handleListStorages()
		case "list_files":
			handleListFiles(req)
		case "upload":
			handleUpload(req)
		case "download":
			handleDownload(req)
		case "delete":
			handleDelete(req)
		default:
			out(map[string]string{"error": "unknown cmd: " + cmd})
		}
	}
	if device != nil {
		mtpx.Dispose(device)
		device = nil
	}
}

func handleListStorages() {
	dev, err := getDevice()
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}
	info, err := mtpx.FetchDeviceInfo(dev)
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}
	storages, err := mtpx.FetchStorages(dev)
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}
	deviceName := ""
	if info != nil {
		if info.Model != "" {
			deviceName = info.Model
		} else if info.Manufacturer != "" {
			deviceName = info.Manufacturer
		}
	}
	outStorages := make([]map[string]interface{}, 0, len(storages))
	for _, s := range storages {
		outStorages = append(outStorages, map[string]interface{}{
			"storageId":        strconv.FormatUint(uint64(s.Sid), 10),
			"description":      "",
			"maxCapacity":      s.Info.MaxCapability,
			"freeSpaceInBytes": s.Info.FreeSpaceInBytes,
		})
	}
	out(map[string]interface{}{
		"storages":   outStorages,
		"deviceName": deviceName,
	})
}

func handleListFiles(req map[string]json.RawMessage) {
	var storageId string
	var pathStr string
	_ = json.Unmarshal(req["storageId"], &storageId)
	_ = json.Unmarshal(req["path"], &pathStr)
	if pathStr == "" {
		pathStr = "/"
	}
	sid, _ := strconv.ParseUint(storageId, 10, 32)
	storageIdU32 := uint32(sid)

	dev, err := getDevice()
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}

	var files []map[string]interface{}
	_, _, _, err = mtpx.Walk(dev, storageIdU32, pathStr, false, true, false, func(objectId uint32, fi *mtpx.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if fi == nil {
			return nil
		}
		files = append(files, map[string]interface{}{
			"objectId": objectId,
			"name":     fi.Name,
			"fullPath": fi.FullPath,
			"size":     fi.Size,
			"isDir":    fi.IsDir,
		})
		return nil
	})
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}
	out(map[string]interface{}{"files": files})
}

func handleUpload(req map[string]json.RawMessage) {
	var storageId, source, destination string
	_ = json.Unmarshal(req["storageId"], &storageId)
	_ = json.Unmarshal(req["source"], &source)
	_ = json.Unmarshal(req["destination"], &destination)
	if source == "" || destination == "" {
		out(map[string]string{"error": "missing source or destination"})
		return
	}
	sid, _ := strconv.ParseUint(storageId, 10, 32)
	storageIdU32 := uint32(sid)

	dev, err := getDevice()
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}

	_, _, _, err = mtpx.UploadFiles(dev, storageIdU32, []string{source}, destination, false, nil, func(*mtpx.ProgressInfo, error) error { return nil })
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}
	out(map[string]bool{"ok": true})
}

func handleDelete(req map[string]json.RawMessage) {
	var storageId string
	_ = json.Unmarshal(req["storageId"], &storageId)

	var paths []string
	_ = json.Unmarshal(req["paths"], &paths)
	if len(paths) == 0 {
		out(map[string]string{"error": "missing paths"})
		return
	}
	sid, _ := strconv.ParseUint(storageId, 10, 32)
	storageIdU32 := uint32(sid)

	dev, err := getDevice()
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}

	// Delete files one by one with proper error reporting.
	// go-mtpx's DeleteFile silently returns nil on errors, so we resolve
	// each path to an objectId first and call DeleteObject directly.
	deletedCount := 0
	var errors []string
	for _, p := range paths {
		fc, err := mtpx.FileExists(dev, storageIdU32, []mtpx.FileProp{{ObjectId: 0, FullPath: p}})
		if err != nil {
			errors = append(errors, fmt.Sprintf("%s: lookup failed: %v", p, err))
			continue
		}
		if len(fc) == 0 || !fc[0].Exists || fc[0].FileInfo == nil {
			errors = append(errors, fmt.Sprintf("%s: not found on device", p))
			continue
		}
		objectId := fc[0].FileInfo.ObjectId
		// A folder target (the trash button on an MTP browser folder card) must
		// be emptied first: devices are not required to delete a non-empty
		// association recursively, and some silently do nothing.
		if fc[0].FileInfo.IsDir {
			n, errs := deleteFolderTree(dev, storageIdU32, p, objectId)
			deletedCount += n
			errors = append(errors, errs...)
			continue
		}
		if err := dev.DeleteObject(objectId); err != nil {
			errors = append(errors, fmt.Sprintf("%s: delete failed (objectId=%d): %v", p, objectId, err))
			continue
		}
		deletedCount++
	}

	if len(errors) > 0 && deletedCount == 0 {
		out(map[string]interface{}{"error": strings.Join(errors, "; "), "deletedCount": 0})
		return
	}
	out(map[string]interface{}{"ok": true, "deletedCount": deletedCount, "errors": errors})
}

// deleteFolderTree deletes every object under [fullPath] and then the folder
// itself. Children are removed deepest-first so each directory is already
// empty when its own turn comes. Returns the number of deleted objects and any
// per-object errors; the folder itself is kept when a child survived, so the
// user sees what is left instead of an orphaned tree.
func deleteFolderTree(dev *mtp.Device, storageId uint32, fullPath string, objectId uint32) (int, []string) {
	type treeObject struct {
		objectId uint32
		fullPath string
	}
	var objects []treeObject
	// Walk reports the children of [fullPath], not the folder itself.
	_, _, _, err := mtpx.Walk(dev, storageId, fullPath, true, false, false,
		func(oid uint32, fi *mtpx.FileInfo, err error) error {
			if err != nil {
				return err
			}
			if fi == nil {
				return nil
			}
			objects = append(objects, treeObject{objectId: oid, fullPath: fi.FullPath})
			return nil
		})
	if err != nil {
		return 0, []string{fmt.Sprintf("%s: listing failed: %v", fullPath, err)}
	}

	sort.SliceStable(objects, func(i, j int) bool {
		return strings.Count(objects[i].fullPath, "/") > strings.Count(objects[j].fullPath, "/")
	})

	deleted := 0
	var errors []string
	for _, o := range objects {
		if o.objectId == objectId {
			continue
		}
		if err := dev.DeleteObject(o.objectId); err != nil {
			errors = append(errors, fmt.Sprintf("%s: delete failed (objectId=%d): %v", o.fullPath, o.objectId, err))
			continue
		}
		deleted++
	}
	if len(errors) > 0 {
		return deleted, errors
	}
	if err := dev.DeleteObject(objectId); err != nil {
		return deleted, []string{fmt.Sprintf("%s: delete failed (objectId=%d): %v", fullPath, objectId, err)}
	}
	return deleted + 1, nil
}

func handleDownload(req map[string]json.RawMessage) {
	var storageId, source, destination string
	_ = json.Unmarshal(req["storageId"], &storageId)
	_ = json.Unmarshal(req["source"], &source)
	_ = json.Unmarshal(req["destination"], &destination)
	if source == "" || destination == "" {
		out(map[string]string{"error": "missing source or destination"})
		return
	}
	sid, _ := strconv.ParseUint(storageId, 10, 32)
	storageIdU32 := uint32(sid)

	dev, err := getDevice()
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}

	_, _, err = mtpx.DownloadFiles(dev, storageIdU32, []string{source}, destination, false, nil, func(*mtpx.ProgressInfo, error) error { return nil })
	if err != nil {
		out(map[string]string{"error": err.Error()})
		return
	}
	out(map[string]bool{"ok": true})
}
