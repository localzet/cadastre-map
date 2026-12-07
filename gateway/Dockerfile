FROM node:22-alpine
WORKDIR /app
COPY gateway/server.mjs gateway/gar.mjs gateway/overture.mjs gateway/registry.mjs gateway/housing.mjs gateway/data-status.mjs ./gateway/
COPY gateway/certs/russian_trusted_root_ca.crt ./gateway/certs/russian_trusted_root_ca.crt
COPY site ./site
ENV HOST=0.0.0.0
ENV NODE_EXTRA_CA_CERTS=/app/gateway/certs/russian_trusted_root_ca.crt
RUN mkdir -p /app/registry && chown node:node /app/registry
USER node
EXPOSE 8080
CMD ["node","gateway/server.mjs"]
