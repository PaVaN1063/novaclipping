# Nova Clipping website, production server (Oracle Cloud VM, ARM64).
FROM node:20-bookworm-slim
# ffmpeg makes the small preview copies of clips; DejaVu is the narrator captions font
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm install --no-audit --no-fund
COPY . .
# Google Fonts sometimes answers badly from the VM: try the build up to 3 times.
RUN npm run build || (sleep 15 && npm run build) || (sleep 30 && npm run build)
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
# data/ (settings, connections), storage/ (videos) and inbox/ are mounted from the VM.
CMD ["npm", "start"]
