FROM node:22-alpine
WORKDIR /app
COPY gateway/server.mjs ./gateway/server.mjs
COPY site ./site
ENV HOST=0.0.0.0
USER node
EXPOSE 8080
CMD ["node","gateway/server.mjs"]
