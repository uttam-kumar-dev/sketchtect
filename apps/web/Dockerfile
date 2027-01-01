# Multi-stage build: compile the React app, then serve the static
# output with nginx.
#
# IMPORTANT: this Dockerfile is meant to be built with the REPO ROOT as
# the build context, not apps/web, because apps/web/src imports
# packages/diagram-schema and packages/shared-types by relative path
# (see apps/web/README.md). docker/docker-compose.yml is already set up
# this way, if building manually from the repo root:
#   docker build -f apps/web/Dockerfile -t sketchtect-web .
#
# VITE_API_BASE defaults to localhost:8000, which works out of the box
# since the browser (not this container) is what actually calls the
# API, override it at build time if the server runs somewhere other
# than localhost:8000 for the end user.

FROM node:20-alpine AS build
WORKDIR /repo

# Copy just what npm install needs first, so dependency layers stay
# cached across rebuilds that only touch application code.
COPY apps/web/package.json apps/web/package.json
COPY packages packages
WORKDIR /repo/apps/web
RUN npm install --legacy-peer-deps

WORKDIR /repo
COPY apps/web apps/web

WORKDIR /repo/apps/web
ARG VITE_API_BASE=http://localhost:8000
ENV VITE_API_BASE=$VITE_API_BASE
RUN npm run build

FROM nginx:alpine
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
