import assert from "node:assert/strict";
import test from "node:test";

test("builds redirect and nested allow rules from stored sites", async () => {
  let dynamicRules = [];
  let updateCount = 0;
  const createdAlarms = [];
  const now = Date.now();

  const state = {
    version: 1,
    pausedUntil: null,
    sites: [
      {
        id: "parent",
        domain: "example.com",
        enabled: true,
        messageId: "attention",
        customMessage: "",
        createdAt: 1,
        blockDurationDays: 1,
        blockUntil: now + 24 * 60 * 60 * 1000
      },
      {
        id: "child",
        domain: "mail.example.com",
        enabled: false,
        messageId: "future",
        customMessage: "",
        createdAt: 2
      },
      {
        id: "expired",
        domain: "expired.example.com",
        enabled: true,
        messageId: "blunt",
        customMessage: "",
        createdAt: 3,
        blockDurationDays: 1,
        blockUntil: now - 1
      }
    ]
  };

  globalThis.chrome = {
    runtime: {
      getURL: (path) => `chrome-extension://rest-test/${path}`,
      openOptionsPage: async () => {},
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} }
    },
    storage: {
      local: {
        get: async () => ({ restState: state }),
        set: async () => {}
      },
      onChanged: { addListener: () => {} }
    },
    declarativeNetRequest: {
      getDynamicRules: async () => dynamicRules,
      updateDynamicRules: async ({ removeRuleIds, addRules }) => {
        dynamicRules = dynamicRules
          .filter((rule) => !removeRuleIds.includes(rule.id))
          .concat(addRules);
        updateCount += 1;
      }
    },
    alarms: {
      clear: async () => true,
      create: (name, options) => createdAlarms.push({ name, options }),
      onAlarm: { addListener: () => {} }
    }
  };

  await import(`../background.js?test=${Date.now()}`);

  for (let attempt = 0; attempt < 20 && updateCount === 0; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  assert.equal(updateCount, 1);
  assert.equal(dynamicRules.length, 3);

  const parentRule = dynamicRules.find(
    (rule) => rule.condition.requestDomains[0] === "example.com"
  );
  const childRule = dynamicRules.find(
    (rule) => rule.condition.requestDomains[0] === "mail.example.com"
  );
  const expiredRule = dynamicRules.find(
    (rule) => rule.condition.requestDomains[0] === "expired.example.com"
  );

  assert.equal(parentRule.action.type, "redirect");
  assert.match(parentRule.action.redirect.url, /blocked\.html\?site=parent/);
  assert.equal(parentRule.priority, 2);

  assert.equal(childRule.action.type, "allow");
  assert.equal(childRule.priority, 3);
  assert.equal(expiredRule.action.type, "allow");
  assert.ok(
    createdAlarms.some(
      (alarm) =>
        alarm.name === "touch-grass-site-expired" &&
        alarm.options.when === state.sites[0].blockUntil
    )
  );
});
