FROM node:24-bookworm-slim
WORKDIR /app/family
COPY family/package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY family/server.js family/start.js family/login.js family/client.js family/login.html ./
COPY family/captures/ ./captures/
WORKDIR /app
COPY *.html *.css *.js recipes-preview.json review-data.json ./
COPY assets/ assets/
RUN mkdir /data && chown node:node /data
USER node
ENV KITCHEN_CONFIG=/run/secrets/kitchen.json
CMD ["node", "family/start.js"]
