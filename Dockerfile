FROM node:20-slim
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm install typescript@5.7.2 --no-save && npx tsc
EXPOSE 3000
CMD ["node", "dist/index.js"]
