# node:24-bookworm-slim manifest list, resolved 2026-12-14.
# The list includes linux/amd64.
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

ARG APP_UID=1000
ARG APP_GID=1000

WORKDIR /app/family
COPY family/package.json family/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY family/server.js family/start.js family/healthcheck.js family/backup.js family/backup-status.js family/upgrade-guard.js family/login.js family/webmail.js family/pin-mail.js family/pin-delivery.js family/phone.js family/rustybee.js family/client.js family/login.html ./
COPY family/captures/ ./captures/
COPY family/reviews/ ./reviews/
COPY family/suite/ ./suite/
COPY family/identity/ ./identity/

WORKDIR /app
COPY *.html *.css *.js recipes-preview.json review-data.json ./
COPY assets/ assets/

ARG IMAGE_REV=1
RUN if [ "$APP_GID" != "1000" ]; then groupmod -o -g "$APP_GID" node; fi \
 && if [ "$APP_UID" != "1000" ]; then usermod -o -u "$APP_UID" -g node node; fi \
 && mkdir -p /data /originals /manifests /captures \
 && chown -R node:node /data /originals /manifests /captures

ENV KITCHEN_CONFIG=/run/secrets/kitchen.json \
    KITCHEN_IMAGE_REV=${IMAGE_REV} \
    NODE_ENV=production \
    HOME=/tmp
USER node
EXPOSE 3080
HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 CMD ["node","family/healthcheck.js"]
CMD ["node","family/start.js"]
