//go:build !linux

package main

import (
	"errors"
	"io"
)

func register([]string, io.Reader, io.Writer) error {
	return errors.New("device registration is Linux-only")
}
func legacyEnrollmentLock(func() error) error { return errors.New("device enrollment is Linux-only") }
