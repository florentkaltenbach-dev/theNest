// ── setup.js ──────────────────────────────────────────
// First-run onboarding (admin password + git identity).
// The Hetzner provider token stays in the browser (E6), never here.
// ──────────────────────────────────────────────────────
import { existsSync } from "fs";
import { readFile, writeFile } from "fs/promises";
import { execSync } from "child_process";
import { hostname } from "node:os";
import { sendJson, sendError } from '../server.js';

const SETUP_FILE = "/opt/nest/setup.json";

async function loadSetup() {
  try {
    if (existsSync(SETUP_FILE)) {
      return JSON.parse(await readFile(SETUP_FILE, "utf-8"));
    }
  } catch {}
  return { completed: false };
}

async function saveSetup(state) {
  await writeFile(SETUP_FILE, JSON.stringify(state, null, 2), "utf-8");
}

export function setupRoutes(router) {
  // Check if onboarding is completed (public — no auth needed for initial setup check)
  router.get("/setup/status", async (req, res) => {
    const setup = await loadSetup();
    sendJson(res, { needsSetup: !setup.completed, ...setup });
  });

  // Save the Nest admin credential during first-run onboarding only.
  // The cloud provider token is NOT accepted here — the browser holds it and
  // talks to the provider API directly (E6), so the hub never sees the token.
  // Once setup is complete, this public bootstrap endpoint must not be able to
  // rewrite credentials; authenticated changes belong in dedicated admin routes.
  router.post("/setup/complete", async (req, res) => {
    const setup = await loadSetup();
    if (setup.completed) {
      return sendError(res, 409, "Setup already completed");
    }

    const { adminPassword, gitName, gitEmail } = req.body;
    if (!adminPassword) {
      return sendError(res, 400, "adminPassword required");
    }

    // Write to config.env
    const configPath = process.env.NEST_CONFIG_PATH || "/opt/nest/config.env";
    let content = "";
    try {
      content = await readFile(configPath, "utf-8");
    } catch {}

    // Update or append values
    const updates = {
      NEST_ADMIN_PASSWORD: adminPassword,
    };
    if (gitName) updates.GIT_USER_NAME = gitName;
    if (gitEmail) updates.GIT_USER_EMAIL = gitEmail;

    for (const [key, value] of Object.entries(updates)) {
      const regex = new RegExp(`^${key}=.*$`, "m");
      if (regex.test(content)) {
        content = content.replace(regex, `${key}=${value}`);
      } else {
        content += `\n${key}=${value}`;
      }
    }

    await writeFile(configPath, content, "utf-8");

    // Update process env so hub picks it up immediately
    process.env.NEST_ADMIN_PASSWORD = adminPassword;

    // Configure git identity
    const gName = gitName || "nest";
    const gEmail = gitEmail || `nest@${hostname()}`;
    try {
      execSync(`git config --global user.name ${JSON.stringify(gName)}`);
      execSync(`git config --global user.email ${JSON.stringify(gEmail)}`);
    } catch {}

    // Mark setup as completed
    await saveSetup({ completed: true, completedAt: Date.now() });

    sendJson(res, { success: true });
  });
}
