// Local by default; explicit disposable preview mode tests only its static game.
// Never requests production, owner credentials, push channels or real devices.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { emulator } from "./fixture.mjs";
import { mkdir } from "node:fs/promises";
import { checkedPreviewOrigin } from "./preview-origin.mjs";

test(
  "Neon Swarm desktop, 390px and 320px: play, move and pause in a credential-isolated document",
  { timeout: 120000 },
  async () => {
    const previewRequested =
      process.env.AAG_PREVIEW_ORIGIN !== undefined ||
      process.env.AAG_PREVIEW_PASSWORD_FILE !== undefined;
    if (
      previewRequested &&
      (!process.env.AAG_PREVIEW_ORIGIN ||
        !process.env.AAG_PREVIEW_PASSWORD_FILE)
    )
      throw Error(
        "preview requires explicit origin and private fixture context",
      );
    const preview = previewRequested
      ? checkedPreviewOrigin(process.env.AAG_PREVIEW_ORIGIN)
      : null;
    const captureDir = preview ? undefined : process.env.AAG_GAME_CAPTURES;
    const mf = preview ? null : emulator(null);
    let browser;
    try {
      const origin = preview ?? (await mf.ready).origin;
      if (!preview) assert.equal(new URL(origin).hostname, "127.0.0.1");
      browser = await chromium.launch({
        headless: true,
        ...(process.env.AAG_BROWSER
          ? { executablePath: process.env.AAG_BROWSER }
          : {}),
        args: [
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--disable-background-networking",
          "--no-proxy-server",
        ],
      });
      for (const width of [1366, 390, 320]) {
        const mobile = width < 600,
          height = mobile ? 740 : 800;
        const cx = await browser.newContext({
          viewport: { width, height },
          hasTouch: mobile,
          isMobile: mobile,
          deviceScaleFactor: 1,
          reducedMotion: "reduce",
        });
        try {
          const routes = [],
            anomalies = [],
            errors = [];
          await cx.route("**/*", (route) => {
            const u = new URL(route.request().url());
            if (
              u.origin !== origin ||
              !["/", "/.arcade/neon", "/favicon.ico"].includes(u.pathname)
            ) {
              anomalies.push(u.href);
              return route.abort();
            }
            routes.push(u.pathname);
            return route.continue();
          });
          cx.setDefaultTimeout(9000);
          const p = await cx.newPage();
          p.on("pageerror", (e) => {
            errors.push(e.message);
            console.error(e.message);
          });
          p.on("console", (m) => {
            if (
              m.type() === "error" &&
              /content security policy|refused to/i.test(m.text()) &&
              !m.text().includes("game-csp-check")
            )
              errors.push(m.text());
          });
          const r = await p.goto(origin + "/");
          assert.equal(r.status(), 200);
          assert.equal(await p.title(), "Neon Swarm");
          assert.equal(
            await p
              .locator(
                'link[href*="logo"], link[href*="favicon"], img[src*="logo"]',
              )
              .count(),
            0,
          );
          const frame = await p
            .waitForEvent("framenavigated", {
              predicate: (f) => f.url().endsWith("/.arcade/neon"),
              timeout: 50,
            })
            .catch(() =>
              p.frames().find((f) => f.url().endsWith("/.arcade/neon")),
            );
          assert(frame);
          await frame.locator("#play-btn").waitFor({ state: "visible" });
          const click = (locator) => (mobile ? locator.tap() : locator.click());
          if (captureDir) {
            await mkdir(captureDir, { recursive: true });
            await p.screenshot({
              path: captureDir + "/menu-" + width + ".png",
            });
          }
          await click(frame.locator("#play-btn"));
          await click(frame.locator('[data-skin="1"]').first());
          await click(frame.locator("#start-btn"));
          await frame.waitForFunction(() => state === "play" && gt > 0.15);
          const start = await frame.evaluate(() => P.x);
          if (!mobile) {
            await p.keyboard.down("ArrowRight");
            await frame.waitForFunction((x) => P.x > x + 5, start);
            await p.keyboard.up("ArrowRight");
          }
          const x = Math.round(width * 0.39),
            y = Math.round(height * 0.67),
            x0 = await frame.evaluate(() => P.x);
          let cdp;
          if (mobile) {
            cdp = await cx.newCDPSession(p);
            await cdp.send("Input.dispatchTouchEvent", {
              type: "touchStart",
              touchPoints: [{ x, y, id: 1 }],
            });
            await cdp.send("Input.dispatchTouchEvent", {
              type: "touchMove",
              touchPoints: [{ x: x + 66, y, id: 1 }],
            });
          } else {
            await p.mouse.move(x, y);
            await p.mouse.down();
            await p.mouse.move(x + 66, y, { steps: 6 });
          }
          await frame.waitForFunction((x) => P.x > x + 6 && joy.active, x0);
          if (mobile)
            await cdp.send("Input.dispatchTouchEvent", {
              type: "touchEnd",
              touchPoints: [],
            });
          else await p.mouse.up();
          await frame.waitForFunction(
            () => !joy.active && Math.abs(joy.dx) < 0.01,
          );
          await frame.waitForFunction(() => enemies.length > 0);
          if (captureDir)
            await p.screenshot({
              path: captureDir + "/play-" + width + ".png",
            });
          await click(frame.locator("#pause-btn"));
          await frame.waitForFunction(() => state === "paused");
          await click(frame.locator("#resume-btn"));
          await frame.waitForFunction(() => state === "play");
          assert.equal(
            await frame.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            true,
          );
          // Exercise the actual game's fixed-step simulation without waiting a
          // minute per browser size. Only the test fixture grants extra
          // health, seeds random spawning and moves collectible drops in
          // range. Actual automatic attack, collisions, combo counter, waves
          // and pickup routines remain untouched.
          const combat = await frame.evaluate(() => {
            P.hp = P.maxHp = 100000;
            const realRandom = Math.random;
            let seed = 9157;
            Math.random = () => {
              seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
              return seed / 4294967296;
            };
            let pickup = false,
              boss = false,
              automaticAttack = false;
            try {
              for (let i = 0; i < 8000 && !boss; i++) {
                update();
                if (projs.length) automaticAttack = true;
                if (powerUps.length) {
                  const before = score;
                  const pu = powerUps[0];
                  pu.x = P.x;
                  pu.y = P.y;
                  updatePowerUps();
                  if (score > before) pickup = true;
                }
                if (enemies.some((e) => e.type === "boss")) boss = true;
              }
              render();
              return { kills, maxCombo, pickup, boss, automaticAttack };
            } finally {
              Math.random = realRandom;
            }
          });
          assert(
            combat.kills > 0 &&
              combat.maxCombo >= 2 &&
              combat.automaticAttack &&
              combat.pickup &&
              combat.boss,
            JSON.stringify(combat),
          );
          if (captureDir)
            await p.screenshot({
              path: captureDir + "/wave-" + width + ".png",
            });
          await frame.evaluate(() => die());
          await click(frame.locator("#retry-btn"));
          await frame.waitForFunction(
            () => state === "play" && P.maxHp === CFG.PLAYER_HP,
          );
          const boundary = async (f, direct) => {
            const v = await f.evaluate(async (direct) => {
              const denied = (fn) => {
                try {
                  fn();
                  return false;
                } catch (e) {
                  return e.name === "SecurityError";
                }
              };
              const blocked = await fetch("/game-csp-check").then(
                () => false,
                () => true,
              );
              return {
                origin: self.origin,
                storage: denied(() => localStorage.length),
                cookie: denied(() => document.cookie),
                parent: direct || denied(() => parent.document.body),
                blocked,
              };
            }, direct);
            assert.deepEqual(v, {
              origin: "null",
              storage: true,
              cookie: true,
              parent: true,
              blocked: true,
            });
          };
          await boundary(frame, false);
          await p.goto(origin + "/.arcade/neon");
          await p.locator("#play-btn").waitFor({ state: "visible" });
          await boundary(p, true);
          assert.deepEqual(anomalies, []);
          assert.deepEqual(errors, []);
          assert(routes.includes("/.arcade/neon"));
          console.log(
            width +
              "px: keyboard/mouse or real injected touch, start/auto-attack/combo/pickup/boss/pause/retry, opaque frame+direct-open, restricted network OK (" +
              (preview ? "disposable HTTPS preview" : "local") +
              ")",
          );
        } finally {
          await cx.close();
        }
      }
    } finally {
      await browser?.close();
      await mf?.dispose();
    }
  },
);
