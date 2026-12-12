import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ChannelType, Client, Events, GatewayIntentBits, Routes } from "discord.js";
import { callMessage, reconcileCall, watchedChannel } from "./call.mjs";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Configure ${name}`);
  return value;
}

const token = required("TELAR_DISCORD_TOKEN");
const guildID = required("TELAR_DISCORD_GUILD_ID");
const channelIDs = [...new Set(required("TELAR_DISCORD_CHANNEL_IDS").split(",").map(id => id.trim()))];
// Every voice channel of these guilds gets its own call link.
const openGuildIDs = [...new Set((process.env.TELAR_DISCORD_OPEN_GUILD_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean))];
if ([guildID, ...channelIDs, ...openGuildIDs].some(id => !/^\d{17,20}$/.test(id))) {
  throw new Error("Invalid Discord guild or voice channel ID");
}
const serviceURL = new URL(required("TELAR_INTERNAL_URL"));
const publicURL = new URL(required("TELAR_PUBLIC_URL"));
const roomToken = required("TELAR_BOT_API_TOKEN");
const statePath = process.env.TELAR_DISCORD_STATE_FILE ?? "/data/calls.json";
const chatLink = process.env.TELAR_DISCORD_CHAT_LINK === "true";
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

const saved = await readFile(statePath, "utf8").then(JSON.parse).catch(error => {
  if (error.code !== "ENOENT") throw error;
  return {};
});
const calls = { ...saved };
const callFor = id => calls[id] ??= { active: null, emptySince: null, retiring: [] };
const scope = { guildID, channelIDs, openGuildIDs };
const published = new Map();
await mkdir(dirname(statePath), { recursive: true });

async function save() {
  const tempPath = statePath + ".tmp";
  await writeFile(tempPath, JSON.stringify(calls), { mode: 0o600 });
  await rename(tempPath, statePath);
}

async function roomRequest(key, method) {
  const response = await fetch(new URL(`/api/telar/${key}`, serviceURL), {
    method, headers: { Authorization: `Bearer ${roomToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (method === "DELETE" && response.status === 409) return false;
  if (!response.ok) throw Object.assign(new Error("Telar room API rejected the request"), { status: response.status });
  return true;
}

function channelService(channel) {
  const setStatus = status => client.rest.put(Routes.channelVoiceStatus(channel.id), { body: { status } });
  return {
    async newKey() {
      const response = await fetch(new URL("/api/telar/short", serviceURL), {
        method: "POST", headers: { Authorization: `Bearer ${roomToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw Object.assign(new Error("Could not create a short Telar link"), { status: response.status });
      const { code } = await response.json();
      if (typeof code !== "string" || !/^[0-9A-Za-z]{5}$/.test(code)) {
        throw new Error("Telar returned an invalid short room code");
      }
      return `s/${code}`;
    },
    save,
    async publish(room) {
      const short = room.key.startsWith("s/");
      const url = new URL(short ? `/${room.key}` : `/sala/${room.key}`, publicURL).href;
      if (published.get(channel.id) !== room.key) {
        if (!short) await roomRequest(room.key, "PUT");
        await setStatus(url);
        published.set(channel.id, room.key);
      }
      if (chatLink && !room.messageID) {
        const message = await channel.send({
          content: callMessage(url), nonce: room.key, enforceNonce: true,
          allowedMentions: { parse: [] },
        });
        room.messageID = message.id;
        await save();
      }
    },
    // Discord drops the voice status when the channel empties; publish it again on return.
    async vacated() { published.delete(channel.id); },
    async clear(room) {
      await setStatus(null);
      published.delete(channel.id);
      if (room.messageID) {
        await channel.messages.delete(room.messageID).catch(error => {
          if (error.code !== 10008) throw error;
        });
      }
    },
    retire: key => roomRequest(key, "DELETE"),
  };
}

let scheduled = false;
let checking = false;
async function synchronize() {
  scheduled = true;
  if (checking) return;
  checking = true;
  try {
    while (scheduled && client.isReady()) {
      scheduled = false;
      for (const id of channelIDs) {
        const channel = client.guilds.cache.get(guildID)?.channels.cache.get(id);
        if (channel?.type !== ChannelType.GuildVoice) console.error("Configured voice channel unavailable", id);
      }
      const channels = [...client.guilds.cache.values()].filter(guild => guild.available)
        .flatMap(guild => [...guild.channels.cache.values()])
        .filter(channel => channel.type === ChannelType.GuildVoice && watchedChannel(channel, scope));
      for (const channel of channels) {
        const id = channel.id;
        const occupied = channel.members.some(member => !member.user.bot);
        try {
          await reconcileCall(callFor(id), occupied, Date.now(), channelService(channel));
        } catch (error) {
          console.error("Could not synchronize Telar voice channel", id, error.name, error.status ?? "");
        }
      }
    }
  } finally {
    checking = false;
  }
}

client.on(Events.ClientReady, () => { console.log("Telar Discord bot connected"); void synchronize(); });
client.on(Events.ShardResume, () => { published.clear(); void synchronize(); });
client.on(Events.VoiceStateUpdate, (previous, current) => {
  if (previous.channelId === current.channelId) return;
  const watched = state => state.channel && watchedChannel(state.channel, scope);
  if (watched(previous) || watched(current)) void synchronize();
});
const check = setInterval(() => void synchronize(), 15_000);
check.unref();
try {
  await client.login(token);
} catch (error) {
  console.error("Discord login failed", error.name, error.code ?? "");
  process.exitCode = 1;
  client.destroy();
}
