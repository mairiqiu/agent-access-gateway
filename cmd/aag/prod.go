//go:build !aagfixture

package main

const isFixture = false

func configPath() string { return diskPath }
