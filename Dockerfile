# JOOSONS dashboard server: the API, the built dashboard (installable on phones),
# business card scanning, the WhatsApp webhook and the AI agents. Keep /data on a
# persistent volume (SQLite database with card photos). Configuration is by
# environment variables (see .env.example and README).
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
# "afm" in DB_PATH is the project's old name, kept so existing volumes keep working.
ENV NODE_ENV=production \
    PORT=3001 \
    DB_PATH=/data/afm.db \
    DATASET_PATH=/data/import/crm-dataset.json
VOLUME /data
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+('/'+(process.env.BASE_PATH||'/')+'/').replace(/\/+/g,'/')+'api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.ts"]
