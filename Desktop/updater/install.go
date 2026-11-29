// Package updater installs the official single-executable Windows and Linux editions.
package updater

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const releases = "https://github.com/Kam1kaze00/Gridnote/releases"

var numeric = regexp.MustCompile(`^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$`)

type manifest struct {
	Version string
	Files   map[string]string
}

func newer(version, installed string) bool {
	if !numeric.MatchString(version) || !numeric.MatchString(installed) {
		return false
	}
	left, right := strings.Split(version, "."), strings.Split(installed, ".")
	for i := range left {
		a, _ := strconv.Atoi(left[i])
		b, _ := strconv.Atoi(right[i])
		if a != b {
			return a > b
		}
	}
	return false
}

func verified(data []byte, key string) (manifest, error) {
	var entry struct{ Payload, Signature []byte }
	var m manifest
	pub, err := base64.StdEncoding.DecodeString(key)
	if err != nil || len(pub) != ed25519.PublicKeySize || json.Unmarshal(data, &entry) != nil || !ed25519.Verify(pub, entry.Payload, entry.Signature) {
		return m, errors.New("Gridnote could not verify the publisher’s update signature.")
	}
	err = json.Unmarshal(entry.Payload, &m)
	return m, err
}

func download(ctx context.Context, url string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("The update download returned HTTP %d.", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if int64(len(b)) > limit {
		return nil, errors.New("The update exceeded its download limit.")
	}
	return b, err
}

func Install(ctx context.Context, installed, wanted, key string) error {
	if runtime.GOOS != "windows" && runtime.GOOS != "linux" {
		return errors.New("This desktop edition uses a different installer.")
	}
	data, err := download(ctx, releases+"/latest/download/desktop-update.json", 64<<10)
	if err != nil {
		return err
	}
	m, err := verified(data, key)
	if err != nil {
		return err
	}
	if !newer(m.Version, installed) || m.Version != wanted {
		return errors.New("The available version changed. Check for updates again.")
	}
	archive := "Gridnote-" + runtime.GOOS + "-" + runtime.GOARCH + ".zip"
	digest, err := hex.DecodeString(m.Files[archive])
	if err != nil || len(digest) != sha256.Size {
		return errors.New("No signed download is available for this device.")
	}
	data, err = download(ctx, releases+"/download/v"+m.Version+"/"+archive, 80<<20)
	if err != nil {
		return err
	}
	actual := sha256.Sum256(data)
	if !bytes.Equal(actual[:], digest) {
		return errors.New("The download did not match its signed checksum.")
	}
	path, err := os.Executable()
	if err != nil {
		return err
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return err
	}
	return installArchive(ctx, path, data, wanted)
}

func installArchive(ctx context.Context, target string, data []byte, version string) error {
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	name := "Gridnote"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	entry, err := reader.Open(name)
	if err != nil {
		return err
	}
	defer entry.Close()
	dir, err := os.MkdirTemp(filepath.Dir(target), ".gridnote-update-")
	if err != nil {
		return errors.New("Gridnote needs a writable installation folder. Move the app to a folder you own and retry.")
	}
	// Only remove the staging directory after a successful swap or a clean rollback.
	cleanup := true
	defer func() {
		if cleanup {
			os.RemoveAll(dir)
		}
	}()
	staged := filepath.Join(dir, name)
	f, err := os.OpenFile(staged, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0755)
	if err != nil {
		return err
	}
	n, err := io.Copy(f, io.LimitReader(entry, (128<<20)+1))
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if n > 128<<20 {
		return errors.New("The unpacked update is too large.")
	}
	probe, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	output, err := exec.CommandContext(probe, staged, "--print-version").Output()
	if err != nil || strings.TrimSpace(string(output)) != version {
		return errors.New("The downloaded application could not start on this device.")
	}
	backup := filepath.Join(dir, "previous")
	if err = os.Rename(target, backup); err != nil {
		return err
	}
	rollback := func(cause error) error {
		if err := os.Rename(backup, target); err != nil {
			cleanup = false
			return fmt.Errorf("Could not restore the previous app from %s: %w", backup, err)
		}
		return cause
	}
	if err = os.Rename(staged, target); err != nil {
		return rollback(err)
	}
	child := exec.Command(target, "--no-open", "--finish-update", filepath.Base(dir))
	if err = child.Start(); err != nil {
		if moveErr := os.Rename(target, staged); moveErr != nil {
			cleanup = false
			return moveErr
		}
		return rollback(err)
	}
	cleanup = false
	_ = child.Process.Release()
	return nil
}

// The new process can delete the previous Windows executable once the old server exits.
func Finish(name string) {
	if !regexp.MustCompile(`^\.gridnote-update-[0-9]+$`).MatchString(name) {
		return
	}
	target, err := os.Executable()
	if err != nil {
		return
	}
	dir := filepath.Join(filepath.Dir(target), name)
	for i := 0; i < 30; i++ {
		err = os.Remove(filepath.Join(dir, "previous"))
		if err == nil || os.IsNotExist(err) {
			os.Remove(dir)
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}
