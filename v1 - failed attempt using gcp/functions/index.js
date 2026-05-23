const { Storage } = require("@google-cloud/storage");
const { SecretManagerServiceClient } = require("@google-cloud/secret-manager");
const crypto = require("crypto");

const storage = new Storage();
const secrets = new SecretManagerServiceClient();
const BUCKET = process.env.BUCKET_NAME || "sam-session-capture";
const SECRET_NAME = process.env.SECRET_NAME || "";

let cachedApiKey = null;

async function getApiKey() {
  if (cachedApiKey) return cachedApiKey;
  if (!SECRET_NAME) return "";
  const [version] = await secrets.accessSecretVersion({ name: SECRET_NAME });
  cachedApiKey = version.payload.data.toString("utf-8");
  return cachedApiKey;
}

function extractMetadata(jsonlContent) {
  const lines = jsonlContent.split("\n").filter(Boolean);
  const meta = {
    messageCount: 0,
    userMessages: 0,
    assistantMessages: 0,
    toolUses: [],
    startTime: null,
    endTime: null,
    project: null,
  };

  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    meta.messageCount++;

    if (entry.timestamp) {
      if (!meta.startTime || entry.timestamp < meta.startTime) {
        meta.startTime = entry.timestamp;
      }
      if (!meta.endTime || entry.timestamp > meta.endTime) {
        meta.endTime = entry.timestamp;
      }
    }

    if (entry.type === "user") meta.userMessages++;
    if (entry.type === "assistant") meta.assistantMessages++;

    if (entry.type === "assistant" && Array.isArray(entry.message?.content)) {
      for (const block of entry.message.content) {
        if (block.type === "tool_use" && block.name) {
          meta.toolUses.push(block.name);
        }
      }
    }
  }

  const toolCounts = {};
  for (const t of meta.toolUses) {
    toolCounts[t] = (toolCounts[t] || 0) + 1;
  }
  meta.toolUses = toolCounts;

  return meta;
}

/**
 * HTTP Cloud Function: POST /ingest
 *
 * IAM-authenticated (caller must have cloudfunctions.invoker role).
 * Additionally checks X-API-Key header against secret stored in Secret Manager.
 *
 * Accepts JSON body with: content, project, session_id
 * Or raw body with query params: project, session_id
 */
exports.ingest = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  // Belt-and-suspenders: IAM handles authn, API key adds a second factor
  const apiKey = await getApiKey();
  if (apiKey && req.headers["x-api-key"] !== apiKey) {
    res.status(401).json({ error: "Invalid or missing API key" });
    return;
  }

  try {
    let content = "";
    let project = "unknown";
    let sessionId = crypto.randomUUID();

    if (req.headers["content-type"]?.includes("application/json")) {
      content = req.body.content || "";
      project = req.body.project || project;
      sessionId = req.body.session_id || sessionId;
    } else if (typeof req.body === "string") {
      content = req.body;
      project = req.query.project || project;
      sessionId = req.query.session_id || sessionId;
    } else if (Buffer.isBuffer(req.body)) {
      content = req.body.toString("utf-8");
      project = req.query.project || project;
      sessionId = req.query.session_id || sessionId;
    }

    if (!content) {
      res.status(400).json({ error: "No session content provided" });
      return;
    }

    const bucket = storage.bucket(BUCKET);
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const prefix = `sessions/${project}/${ts}_${sessionId.slice(0, 8)}`;

    const rawFile = bucket.file(`${prefix}/raw.jsonl`);
    await rawFile.save(content, { contentType: "application/jsonl" });

    const meta = extractMetadata(content);
    meta.project = project;
    meta.sessionId = sessionId;
    meta.capturedAt = new Date().toISOString();
    meta.storagePath = prefix;

    const metaFile = bucket.file(`${prefix}/meta.json`);
    await metaFile.save(JSON.stringify(meta, null, 2), {
      contentType: "application/json",
    });

    console.log(`Captured session: ${prefix} (${meta.messageCount} messages)`);

    res.status(200).json({
      ok: true,
      path: prefix,
      messages: meta.messageCount,
    });
  } catch (err) {
    console.error("Ingest error:", err);
    res.status(500).json({ error: "Internal error" });
  }
};

exports.auth = require("./auth").auth;
