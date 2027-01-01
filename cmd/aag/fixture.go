//go:build aagfixture

package main

import "os"

// Test binaries only. Production binaries must NOT set the aagfixture tag.
const isFixture = true

func configPath() string {
	v := os.Getenv("AAG_FIXTURE_CONFIG")
	if v != "" {
		return v
	}
	return diskPath
}
