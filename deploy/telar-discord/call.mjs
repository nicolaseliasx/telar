const emptyGraceMs = 60_000;

export async function reconcileCall(state, occupied, now, service) {
  if (occupied) {
    const current = state.active;
    if (current?.key.startsWith("d-") && !current.messageID && await service.retire(current.key)) {
      state.active = { key: await service.newKey() };
      await service.save();
    }
    if (!state.active || state.emptySince !== null) {
      state.active ??= { key: await service.newKey() };
      state.emptySince = null;
      await service.save();
    }
    await service.publish(state.active);
  } else if (state.active) {
    await service.vacated();
    if (state.emptySince === null) {
      state.emptySince = now;
      await service.save();
    }
    if (now - state.emptySince >= emptyGraceMs) {
      await service.clear(state.active);
      state.retiring.push(state.active.key);
      state.active = null;
      state.emptySince = null;
      await service.save();
    }
  }

  for (const key of [...state.retiring]) {
    if (await service.retire(key)) {
      state.retiring = state.retiring.filter(pending => pending !== key);
      await service.save();
    }
  }
}

export function watchedChannel(channel, { guildID, channelIDs, openGuildIDs }) {
  return openGuildIDs.includes(channel.guildId) || (channel.guildId === guildID && channelIDs.includes(channel.id));
}

export const callMessage = url => `tela ai: ${url}`;
