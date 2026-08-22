import assert from "node:assert/strict";
import test from "node:test";

import {
  applyActiveFrameHint,
  chooseBestFrameContext,
  readTabFrameContexts
} from "../lib/context.js";

test("chooses one focused iframe selection over other frame results", () => {
  const chosen = chooseBestFrameContext([
    {
      frameId: 0,
      documentId: "main",
      result: {
        selection: "",
        linkUrl: "https://example.com/main",
        linkText: "Main link",
        linkIsFocused: true,
        hasFocus: false,
        frameTitle: "Main",
        frameUrl: "https://host.example/",
        framePath: "0"
      }
    },
    {
      frameId: 7,
      documentId: "iframe",
      result: {
        selection: "Iframe selected words",
        before: "Before",
        after: "After",
        linkUrl: "",
        linkText: "",
        linkIsFocused: false,
        hasFocus: true,
        frameTitle: "Frame",
        frameUrl: "https://host.example/frame",
        framePath: "0.0"
      }
    }
  ]);

  assert.equal(chosen.frameId, 7);
  assert.equal(chosen.selection, "Iframe selected words");
  assert.equal(chosen.frameUrl, "https://host.example/frame");
});

test("prefers a focused iframe link over a stale unfocused selection", () => {
  const chosen = chooseBestFrameContext([
    {
      frameId: 3,
      result: {
        selection: "Old selection",
        hasFocus: false,
        frameUrl: "https://host.example/old",
        framePath: "0.0"
      }
    },
    {
      frameId: 9,
      result: {
        linkUrl: "https://example.com/focused",
        linkText: "Focused link",
        linkIsFocused: true,
        hasFocus: false,
        wasActive: true,
        frameTitle: "Frame",
        frameUrl: "https://host.example/frame",
        framePath: "0.1"
      }
    }
  ]);

  assert.equal(chosen.frameId, 9);
  assert.equal(chosen.linkText, "Focused link");
});

test("restores the active iframe after opening the popup removes page focus", () => {
  const hinted = applyActiveFrameHint(
    [
      {
        frameId: 0,
        result: {
          selection: "Stale main selection",
          hasFocus: false,
          frameUrl: "https://host.example/",
          framePath: "0"
        }
      },
      {
        frameId: 5,
        result: {
          linkUrl: "https://example.com/frame-link",
          linkText: "Previously focused link",
          linkIsFocused: true,
          hasFocus: false,
          frameUrl: "https://host.example/frame",
          framePath: "0.1"
        }
      }
    ],
    {
      frameUrl: "https://host.example/frame",
      framePath: "0.1"
    }
  );

  assert.equal(hinted[0].result.wasActive, false);
  assert.equal(hinted[1].result.wasActive, true);
  assert.equal(chooseBestFrameContext(hinted).frameId, 5);
});

test("distinguishes active frames that share the same URL", () => {
  const hinted = applyActiveFrameHint(
    [
      {
        frameId: 2,
        result: {
          selection: "Stale duplicate-frame selection",
          frameUrl: "https://host.example/repeated",
          framePath: "0.0"
        }
      },
      {
        frameId: 3,
        result: {
          linkUrl: "https://example.com/active",
          linkText: "Active duplicate-frame link",
          linkIsFocused: true,
          frameUrl: "https://host.example/repeated",
          framePath: "0.1"
        }
      }
    ],
    {
      frameUrl: "https://host.example/repeated",
      framePath: "0.1"
    }
  );

  assert.equal(hinted[0].result.wasActive, false);
  assert.equal(hinted[1].result.wasActive, true);
  assert.equal(chooseBestFrameContext(hinted).frameId, 3);
});

test("breaks equal frame-result ties deterministically and ignores unsafe links", () => {
  const chosen = chooseBestFrameContext([
    {
      frameId: 8,
      documentId: "z",
      result: {
        linkUrl: "javascript:alert(1)",
        linkIsFocused: true,
        hasFocus: true
      }
    },
    {
      frameId: 4,
      documentId: "b",
      result: {
        selection: "Same priority",
        hasFocus: true,
        frameUrl: "https://host.example/b"
      }
    },
    {
      frameId: 4,
      documentId: "a",
      result: {
        selection: "Deterministic winner",
        hasFocus: true,
        frameUrl: "https://host.example/a"
      }
    }
  ]);

  assert.equal(chosen.documentId, "a");
  assert.equal(chosen.selection, "Deterministic winner");
});

test("uses all eligible frames and tolerates restricted-frame failure", async () => {
  const calls = [];
  const mainFrameResult = [
    {
      frameId: 0,
      result: [
        {
          selection: "",
          framePath: "0",
          frameUrl: "https://host.example/",
          wasActive: false
        },
        {
          selection: "Same-origin fallback",
          framePath: "0.0",
          frameUrl: "https://host.example/frame",
          wasActive: true
        }
      ]
    }
  ];
  const scripting = {
    async executeScript(options) {
      calls.push(options.target);
      if (options.func.name === "collectActiveFrameHint") {
        return [
          {
            frameId: 0,
            result: {
              frameUrl: "https://host.example/frame",
              framePath: "0.0"
            }
          }
        ];
      }
      if (options.target.allFrames) {
        throw new Error("A restricted frame rejected injection");
      }
      return mainFrameResult;
    }
  };

  assert.deepEqual(await readTabFrameContexts(scripting, 42), [
    {
      frameId: 0,
      documentId: "accessible-0",
      result: mainFrameResult[0].result[0]
    },
    {
      frameId: 0,
      documentId: "accessible-0.0",
      result: mainFrameResult[0].result[1]
    }
  ]);
  assert.deepEqual(calls, [
    { tabId: 42 },
    { tabId: 42, allFrames: true },
    { tabId: 42 }
  ]);
});
