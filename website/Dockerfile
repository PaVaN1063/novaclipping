# Nova Clipping website, production server (Oracle Cloud VM, ARM64).
FROM node:20-bookworm-slim
# ffmpeg makes the small preview copies of clips; DejaVu is the narrator captions font;
# Noto has Telugu + Hindi letters for the lyric clips (Songs page)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core fonts-noto-core fontconfig curl ca-certificates && rm -rf /var/lib/apt/lists/*
# Lyric clip fonts (Google Fonts, open licence). A missing one falls back to Noto, the build never fails on it.
RUN mkdir -p /usr/share/fonts/truetype/nova && cd /usr/share/fonts/truetype/nova && \
    (curl -fsSL -o "Poppins-ExtraBold.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/poppins/Poppins-ExtraBold.ttf" || echo "font missing: poppins/Poppins-ExtraBold.ttf") && \
    (curl -fsSL -o "Pacifico-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/pacifico/Pacifico-Regular.ttf" || echo "font missing: pacifico/Pacifico-Regular.ttf") && \
    (curl -fsSL -o "Anton-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/anton/Anton-Regular.ttf" || echo "font missing: anton/Anton-Regular.ttf") && \
    (curl -fsSL -o "DancingScript[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/dancingscript/DancingScript%5Bwght%5D.ttf" || echo "font missing: dancingscript/DancingScript%5Bwght%5D.ttf") && \
    (curl -fsSL -o "PlayfairDisplay-Italic[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/playfairdisplay/PlayfairDisplay-Italic%5Bwght%5D.ttf" || echo "font missing: playfairdisplay/PlayfairDisplay-Italic%5Bwght%5D.ttf") && \
    (curl -fsSL -o "Montserrat[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf" || echo "font missing: montserrat/Montserrat%5Bwght%5D.ttf") && \
    (curl -fsSL -o "Ramabhadra-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/ramabhadra/Ramabhadra-Regular.ttf" || echo "font missing: ramabhadra/Ramabhadra-Regular.ttf") && \
    (curl -fsSL -o "Mallanna-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/mallanna/Mallanna-Regular.ttf" || echo "font missing: mallanna/Mallanna-Regular.ttf") && \
    (curl -fsSL -o "Kalam-Bold.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/kalam/Kalam-Bold.ttf" || echo "font missing: kalam/Kalam-Bold.ttf") && \
    (curl -fsSL -o "YatraOne-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/yatraone/YatraOne-Regular.ttf" || echo "font missing: yatraone/YatraOne-Regular.ttf") && \
    fc-cache -f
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
