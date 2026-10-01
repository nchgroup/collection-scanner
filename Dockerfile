FROM node:16-alpine
WORKDIR /app
COPY . .
RUN npm install && chown -R node:node /app
USER node
ENTRYPOINT [ "node","src/cli.js" ]
