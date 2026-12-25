FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
ENV MAX_AUDIO_MB=300 BACKEND=backend:8000
COPY --from=build /app/dist /usr/share/nginx/html
# The image fills in ${MAX_AUDIO_MB} and ${BACKEND} when it starts.
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY security-headers.conf /etc/nginx/security-headers.conf
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
