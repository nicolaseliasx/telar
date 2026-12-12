FROM node:26-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY bot.mjs call.mjs ./
RUN mkdir /data && chown node:node /data
USER node
CMD ["node", "bot.mjs"]
