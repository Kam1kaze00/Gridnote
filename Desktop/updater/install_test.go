package updater

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestManifest(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(nil)
	payload := []byte(`{"version":"1.10.0","files":{}}`)
	signature := ed25519.Sign(key, payload)
	env := func() []byte {
		v, _ := json.Marshal(map[string][]byte{"payload": payload, "signature": signature})
		return v
	}
	public := base64.StdEncoding.EncodeToString(pub)
	m, err := verified(env(), public)
	if err != nil || !newer(m.Version, "1.9.9") || newer("1.9.9", m.Version) || newer(m.Version, m.Version) {
		t.Fatal("Unexpected version", err)
	}
	payload[5] ^= 1
	if _, err = verified(env(), public); err == nil {
		t.Fatal("An altered release manifest was accepted")
	}
}

func TestInstallAndRestart(t *testing.T) {
	dir := t.TempDir()
	name := "Gridnote"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	path := filepath.Join(dir, name)
	// A real executable exercises Windows file locks and the relaunch handshake.
	source := filepath.Join(dir, "fixture.go")
	err := os.WriteFile(source, []byte(`package main
import ("fmt";"os";"time")
func main(){switch os.Args[1]{
case "--print-version": fmt.Print("1.10.0")
case "--no-open": os.WriteFile(os.Args[0]+".started",[]byte("ready"),0600)
case "--hold": time.Sleep(time.Minute)
}}`), 0600)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("go", "build", "-o", path, source).CombinedOutput(); err != nil {
		t.Fatalf("%s: %v", out, err)
	}
	old := exec.Command(path, "--hold")
	if err = old.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { old.Process.Kill(); old.Wait() }()
	binary, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	z := zip.NewWriter(&archive)
	f, err := z.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	f.Write(binary)
	z.Close()
	if err = installArchive(context.Background(), path, archive.Bytes(), "2.0.0"); err == nil {
		t.Fatal("Installed mismatched build")
	}
	if err = installArchive(context.Background(), path, archive.Bytes(), "1.10.0"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		if _, err := os.Stat(path + ".started"); err == nil {
			return
		}
		time.Sleep(30 * time.Millisecond)
	}
	t.Fatal("Updated executable did not relaunch")
}
