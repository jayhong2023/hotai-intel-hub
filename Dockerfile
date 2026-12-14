FROM node:24-slim AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001
ENV DEPLOY_MODE=private
COPY package*.json ./
RUN npm ci --omit=dev && npm install -g tsx
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/db ./db
COPY --from=builder /app/presets ./presets
RUN mkdir -p /app/data
EXPOSE 3001
CMD ["tsx", "server/index.ts"]
