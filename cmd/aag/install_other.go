//go:build !linux

package main

import (
	"errors"
	"io"
)

func installCLI([]string, io.Writer) error {
	return errors.New("device installation is Linux-only; this release supports requests on this OS")
}
