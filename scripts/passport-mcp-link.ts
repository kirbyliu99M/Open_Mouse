/**
 * Prints the hand-passport connector link for one user (2026-12-13, candidate).
 *
 *   PASSPORT_MCP_SECRET=... npx tsx scripts/passport-mcp-link.ts <userId> <origin>
 *
 * The user must also be listed in PASSPORT_MCP_USERS on the deployment, with
 * the same secret. The link works like a password: paste it only into your own
 * assistant's connector settings. Rotating PASSPORT_MCP_SECRET revokes every
 * link at once.
 */
import {
  MIN_SECRET_LENGTH,
  mintPassportKey,
} from "../src/server/passport-mcp/link";

const [userId, origin] = process.argv.slice(2);
const secret = process.env.PASSPORT_MCP_SECRET?.trim() ?? "";
if (!userId || !origin) {
  console.error("usage: passport-mcp-link.ts <userId> <origin>");
  process.exit(1);
}
if (secret.length < MIN_SECRET_LENGTH) {
  console.error(
    `PASSPORT_MCP_SECRET must be set and at least ${MIN_SECRET_LENGTH} characters.`,
  );
  process.exit(1);
}
console.log(
  `${origin.replace(/\/$/, "")}/api/mcp/${mintPassportKey(secret, userId)}`,
);
