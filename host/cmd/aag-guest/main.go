// The guest client has only a per-session request broker. It contains no
// device key, controller credentials, host installer or privileged executor.
package main

import (
	"example.org/aag-host/internal/hub"
	"example.org/aag-host/internal/wire"
	"fmt"
	"net"
	"os"
	"strconv"
	"time"
)

func main() {
	if e := run(os.Args[1:]); e != nil {
		fmt.Fprintln(os.Stderr, "aag:", e)
		os.Exit(1)
	}
}
func run(a []string) error {
	var req wire.GuestRequest
	if len(a) == 1 && a[0] == "resources" {
		req.Kind = "resources"
	} else if len(a) == 5 && a[0] == "request" && (a[1] == "directory" || a[1] == "command") && hub.ValidID(a[2]) {
		ttl, e := strconv.Atoi(a[4])
		if e != nil || ttl < 1 || (a[1] == "directory" && ttl > 86400 || a[1] == "command" && ttl > 300) {
			return fmt.Errorf("invalid TTL seconds")
		}
		req = wire.GuestRequest{Kind: a[1], Resource: a[2], Mode: a[3], TTL: ttl}
	} else if len(a) == 3 && a[0] == "consume" && hub.ValidID(a[1]) && hub.ValidID(a[2]) {
		req = wire.GuestRequest{Kind: "consume", Request: a[1], Resource: a[2]}
	} else {
		return fmt.Errorf("usage: aag resources | aag request directory RESOURCE ro|rw TTL_SECONDS | aag request command RESOURCE once TTL_SECONDS | aag consume REQUEST RESOURCE")
	}
	c, e := net.DialTimeout("unix", "/aag/control.sock", 2*time.Second)
	if e != nil {
		return e
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(15 * time.Second))
	if e = wire.WriteJSON(c, req); e != nil {
		return e
	}
	var r wire.Reply
	if e = wire.ReadJSON(c, &r, 32768); e != nil {
		return e
	}
	fmt.Println(r.Text)
	if !r.OK {
		return fmt.Errorf("request denied")
	}
	return nil
}
