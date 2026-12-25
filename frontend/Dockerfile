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
EXPOSE 80
