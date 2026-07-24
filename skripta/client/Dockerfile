# Multi-stage build: Vite build + SSR prerender pass (client/package.json's
# own "build" script), then served by nginx — a static SPA has no reason to
# run inside a Node process at runtime.
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# VITE_SITE_URL must be a real build-time arg in production (see
# production_tasks.md's SEO category) — left as a build ARG so it's
# supplied at image-build time, not baked into this Dockerfile.
ARG VITE_SITE_URL=https://example.com
ENV VITE_SITE_URL=$VITE_SITE_URL
RUN npm run build

FROM nginx:1.27-alpine AS runtime
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost/ || exit 1
