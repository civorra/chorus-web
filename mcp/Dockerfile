# mcp/Dockerfile — Service MCP chorus-kb (Phase MVP)
#
# Stratégie deps :
#   Les deps npm sont installées dans /app/node_modules lors du build.
#   Le code source (index.js, tools/, guards.js) arrive via le volume
#   ${CHORUS_HOME}:/chorus monté au runtime — pas de COPY source ici.
#   NODE_PATH=/app/node_modules permet à Node de résoudre les modules
#   depuis le répertoire de travail /chorus/web/mcp/.
#
# Pas de Perl, pas de LibreOffice — image légère (~120 Mo vs ~2 Go pour chorus).

FROM node:20-alpine

# Répertoire de build : installation des deps dans /app
WORKDIR /app
COPY mcp/package.json ./package.json
RUN npm install --omit=dev

# Répertoire de travail à l'exécution : /chorus/web/mcp
# (chemin réel après montage du volume ${CHORUS_HOME}:/chorus)
WORKDIR /chorus/web/mcp

# NODE_PATH : permet de résoudre @modelcontextprotocol/sdk, zod, express
# depuis /app/node_modules même si CWD est /chorus/web/mcp
ENV NODE_PATH=/app/node_modules

# Port MCP
EXPOSE 3002

CMD ["node", "index.js"]
