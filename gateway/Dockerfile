FROM node:22-alpine
WORKDIR /app
COPY gateway/server.mjs ./server.mjs
USER node
EXPOSE 8080
CMD ["node","server.mjs"]
