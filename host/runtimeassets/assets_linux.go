//go:build linux && amd64

package runtimeassets

import (
	"crypto/sha256"
	"embed"
	"fmt"
)

//go:embed generated/*
var fs embed.FS

func Crun() ([]byte, error) {
	b, e := fs.ReadFile("generated/crun-amd64")
	if e != nil {
		return nil, e
	}
	if fmt.Sprintf("%x", sha256.Sum256(b)) != "647c77b65c8b2c43eb463eebda3959d9efc24e2aac3a8ac440dd2c75b12ec811" {
		return nil, fmt.Errorf("embedded crun pinned digest mismatch")
	}
	return b, nil
}
func Busybox() ([]byte, error) { return fs.ReadFile("generated/busybox") }
func Guest() ([]byte, error)   { return fs.ReadFile("generated/aag-guest") }
func FDProbe() ([]byte, error) { return fs.ReadFile("generated/fdcheck") }
