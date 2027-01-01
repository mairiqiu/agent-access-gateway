import test from "node:test";
import assert from "node:assert/strict";
import { emulator } from "./fixture.mjs";
import { createHash } from "node:crypto";
const origin = "https://fixture.example";

test("two public static pages preserve isolation without requiring a D1 migration or an owner", async () => {
  const mf = emulator(null);
  try {
    for (const route of ["/", "/.arcade/neon"]) {
      const res = await mf.dispatchFetch(origin + route);
      assert.equal(res.status, 200);
      assert.equal(res.headers.has("set-cookie"), false);
      const csp = res.headers.get("content-security-policy"),
        doc = await res.text();
      for (const directive of [
        "default-src 'none'",
        "connect-src 'none'",
        "worker-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "script-src-attr 'none'",
        "style-src-attr 'none'",
      ])
        assert(csp.includes(directive), directive);
      assert(!/unsafe-inline|unsafe-eval|allow-same-origin/i.test(csp));
      assert(
        !/\/console|ADMIN_PATH|ADMIN_PASSWORD|\/api\/(?:pair|enroll)|__Host-aag/i.test(
          doc,
        ),
      );
      assert(
        !/(?:<link|<script|<img|<audio)\b[^>]*(?:src|href)="https?:/i.test(doc),
      );
      if (route === "/") {
        assert(doc.includes('sandbox="allow-scripts"'));
        assert(csp.includes("script-src 'none'"));
      } else {
        assert(csp.includes("sandbox allow-scripts;"));
        const code = /<script>([\s\S]*?)<\/script>/.exec(doc)[1],
          style = /<style>([\s\S]*?)<\/style>/.exec(doc)[1];
        for (const s of [code, style])
          assert(
            csp.includes(
              "'sha256-" +
                createHash("sha256").update(s).digest("base64") +
                "'",
            ),
          );
        assert(code.includes("Copyright (c) 2026 Aadarsha Thapa Magar"));
        assert(
          !/\b(?:localStorage|sessionStorage|fetch|XMLHttpRequest|WebSocket|AudioContext|serviceWorker|indexedDB|CrazyGames)\b/.test(
            code,
          ),
        );
      }
      // The public document is byte-identical whether a visitor presents
      // a cookie or not; it never sends a cookie or owner-state marker.
      const cookieVisitor = await mf.dispatchFetch(
        origin + route + "?fixture=public",
        {
          headers: { Cookie: "__Host-aag=not-a-real-session" },
        },
      );
      assert.equal(cookieVisitor.status, 200);
      assert.equal(await cookieVisitor.text(), doc);
      assert.equal(cookieVisitor.headers.has("set-cookie"), false);
      assert.equal(cookieVisitor.headers.get("content-security-policy"), csp);
      const head = await mf.dispatchFetch(origin + route, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
      assert.equal(head.headers.get("content-security-policy"), csp);
      assert.equal(
        (await mf.dispatchFetch(origin + route, { method: "POST" })).status,
        404,
      );
    }
    assert.equal(
      (await mf.dispatchFetch(origin + "/.arcade/unknown")).status,
      404,
    );
    const consoleDoc = await mf.dispatchFetch(origin + "/console");
    assert(
      consoleDoc.headers
        .get("content-security-policy")
        .includes("frame-ancestors 'none'"),
    );
    assert(
      !consoleDoc.headers.get("content-security-policy").includes("sandbox"),
    );
  } finally {
    await mf.dispose();
  }
});
