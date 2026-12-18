FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_APP_NAME="ITC Guard"
ARG VITE_PRO_PRICE_PAISE=499900
ENV VITE_APP_NAME=$VITE_APP_NAME VITE_PRO_PRICE_PAISE=$VITE_PRO_PRICE_PAISE
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
