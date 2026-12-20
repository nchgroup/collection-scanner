FROM node:latest
WORKDIR /app
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile && chown -R node:node /app
USER node
ENTRYPOINT [ "node","src/cli.js" ]
