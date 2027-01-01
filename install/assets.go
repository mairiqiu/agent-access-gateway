// Package install embeds the reviewed installer and matching SSH policy.
// No shell snippet, environment variable or remote download supplies these files.
package install

import "embed"

//go:embed linux.sh agent-match.conf
var Assets embed.FS
