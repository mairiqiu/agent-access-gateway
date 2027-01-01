//go:build !linux

package main

import "errors"

func checkConfigPath(string, bool) error {
	return errors.New("device enrollment and enforcement are Linux-only")
}
func writeConfig(string, cfg) error { return errors.New("device enrollment is Linux-only") }
