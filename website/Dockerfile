# Nova Clipping website, production server (Oracle Cloud VM, ARM64).
FROM node:20-bookworm-slim
# ffmpeg makes the small preview copies of clips; DejaVu is the narrator captions font;
# Noto has Telugu + Hindi letters for the lyric clips (Songs page); Python + OpenCV find the faces
# in song videos so the lyrics never cover them
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core fonts-noto-core fontconfig curl ca-certificates python3 python3-pip && rm -rf /var/lib/apt/lists/*
# Lyric clip fonts (Google Fonts, open licence): bold, condensed, script, slab, serif, stencil and
# retro display fonts, plus Telugu, Hindi, Tamil and Kannada ones. A missing one falls back to Noto,
# the build never fails on it.
RUN mkdir -p /usr/share/fonts/truetype/nova && cd /usr/share/fonts/truetype/nova && \
    (curl -fsSL -o "Anton-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/anton/Anton-Regular.ttf" || echo "font missing: anton/Anton-Regular.ttf") && \
    (curl -fsSL -o "BebasNeue-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/bebasneue/BebasNeue-Regular.ttf" || echo "font missing: bebasneue/BebasNeue-Regular.ttf") && \
    (curl -fsSL -o "Oswald[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/oswald/Oswald%5Bwght%5D.ttf" || echo "font missing: oswald/Oswald[wght].ttf") && \
    (curl -fsSL -o "LeagueGothic[wdth].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/leaguegothic/LeagueGothic%5Bwdth%5D.ttf" || echo "font missing: leaguegothic/LeagueGothic[wdth].ttf") && \
    (curl -fsSL -o "AlfaSlabOne-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/alfaslabone/AlfaSlabOne-Regular.ttf" || echo "font missing: alfaslabone/AlfaSlabOne-Regular.ttf") && \
    (curl -fsSL -o "Bungee-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/bungee/Bungee-Regular.ttf" || echo "font missing: bungee/Bungee-Regular.ttf") && \
    (curl -fsSL -o "Righteous-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/righteous/Righteous-Regular.ttf" || echo "font missing: righteous/Righteous-Regular.ttf") && \
    (curl -fsSL -o "Bangers-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/bangers/Bangers-Regular.ttf" || echo "font missing: bangers/Bangers-Regular.ttf") && \
    (curl -fsSL -o "LuckiestGuy-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/apache/luckiestguy/LuckiestGuy-Regular.ttf" || echo "font missing: luckiestguy/LuckiestGuy-Regular.ttf") && \
    (curl -fsSL -o "BlackOpsOne-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/blackopsone/BlackOpsOne-Regular.ttf" || echo "font missing: blackopsone/BlackOpsOne-Regular.ttf") && \
    (curl -fsSL -o "BowlbyOne-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/bowlbyone/BowlbyOne-Regular.ttf" || echo "font missing: bowlbyone/BowlbyOne-Regular.ttf") && \
    (curl -fsSL -o "RubikMonoOne-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/rubikmonoone/RubikMonoOne-Regular.ttf" || echo "font missing: rubikmonoone/RubikMonoOne-Regular.ttf") && \
    (curl -fsSL -o "StardosStencil-Bold.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/stardosstencil/StardosStencil-Bold.ttf" || echo "font missing: stardosstencil/StardosStencil-Bold.ttf") && \
    (curl -fsSL -o "Poppins-ExtraBold.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/poppins/Poppins-ExtraBold.ttf" || echo "font missing: poppins/Poppins-ExtraBold.ttf") && \
    (curl -fsSL -o "Pacifico-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/pacifico/Pacifico-Regular.ttf" || echo "font missing: pacifico/Pacifico-Regular.ttf") && \
    (curl -fsSL -o "Lobster-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/lobster/Lobster-Regular.ttf" || echo "font missing: lobster/Lobster-Regular.ttf") && \
    (curl -fsSL -o "KaushanScript-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/kaushanscript/KaushanScript-Regular.ttf" || echo "font missing: kaushanscript/KaushanScript-Regular.ttf") && \
    (curl -fsSL -o "Yellowtail-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/apache/yellowtail/Yellowtail-Regular.ttf" || echo "font missing: yellowtail/Yellowtail-Regular.ttf") && \
    (curl -fsSL -o "Satisfy-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/apache/satisfy/Satisfy-Regular.ttf" || echo "font missing: satisfy/Satisfy-Regular.ttf") && \
    (curl -fsSL -o "DancingScript[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/dancingscript/DancingScript%5Bwght%5D.ttf" || echo "font missing: dancingscript/DancingScript[wght].ttf") && \
    (curl -fsSL -o "AbrilFatface-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/abrilfatface/AbrilFatface-Regular.ttf" || echo "font missing: abrilfatface/AbrilFatface-Regular.ttf") && \
    (curl -fsSL -o "DMSerifDisplay-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/dmserifdisplay/DMSerifDisplay-Regular.ttf" || echo "font missing: dmserifdisplay/DMSerifDisplay-Regular.ttf") && \
    (curl -fsSL -o "PlayfairDisplay-Italic[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/playfairdisplay/PlayfairDisplay-Italic%5Bwght%5D.ttf" || echo "font missing: playfairdisplay/PlayfairDisplay-Italic[wght].ttf") && \
    (curl -fsSL -o "Shrikhand-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/shrikhand/Shrikhand-Regular.ttf" || echo "font missing: shrikhand/Shrikhand-Regular.ttf") && \
    (curl -fsSL -o "Ultra-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/apache/ultra/Ultra-Regular.ttf" || echo "font missing: ultra/Ultra-Regular.ttf") && \
    (curl -fsSL -o "PermanentMarker-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/apache/permanentmarker/PermanentMarker-Regular.ttf" || echo "font missing: permanentmarker/PermanentMarker-Regular.ttf") && \
    (curl -fsSL -o "Montserrat[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf" || echo "font missing: montserrat/Montserrat[wght].ttf") && \
    (curl -fsSL -o "Ramabhadra-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/ramabhadra/Ramabhadra-Regular.ttf" || echo "font missing: ramabhadra/Ramabhadra-Regular.ttf") && \
    (curl -fsSL -o "Mallanna-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/mallanna/Mallanna-Regular.ttf" || echo "font missing: mallanna/Mallanna-Regular.ttf") && \
    (curl -fsSL -o "Timmana-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/timmana/Timmana-Regular.ttf" || echo "font missing: timmana/Timmana-Regular.ttf") && \
    (curl -fsSL -o "NTR-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/ntr/NTR-Regular.ttf" || echo "font missing: ntr/NTR-Regular.ttf") && \
    (curl -fsSL -o "Gidugu-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/gidugu/Gidugu-Regular.ttf" || echo "font missing: gidugu/Gidugu-Regular.ttf") && \
    (curl -fsSL -o "Suranna-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/suranna/Suranna-Regular.ttf" || echo "font missing: suranna/Suranna-Regular.ttf") && \
    (curl -fsSL -o "RaviPrakash-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/raviprakash/RaviPrakash-Regular.ttf" || echo "font missing: raviprakash/RaviPrakash-Regular.ttf") && \
    (curl -fsSL -o "BalooTammudu2[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/balootammudu2/BalooTammudu2%5Bwght%5D.ttf" || echo "font missing: balootammudu2/BalooTammudu2[wght].ttf") && \
    (curl -fsSL -o "AnekTelugu[wdth,wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/anektelugu/AnekTelugu%5Bwdth,wght%5D.ttf" || echo "font missing: anektelugu/AnekTelugu[wdth,wght].ttf") && \
    (curl -fsSL -o "YatraOne-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/yatraone/YatraOne-Regular.ttf" || echo "font missing: yatraone/YatraOne-Regular.ttf") && \
    (curl -fsSL -o "Kalam-Bold.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/kalam/Kalam-Bold.ttf" || echo "font missing: kalam/Kalam-Bold.ttf") && \
    (curl -fsSL -o "Teko[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/teko/Teko%5Bwght%5D.ttf" || echo "font missing: teko/Teko[wght].ttf") && \
    (curl -fsSL -o "RozhaOne-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/rozhaone/RozhaOne-Regular.ttf" || echo "font missing: rozhaone/RozhaOne-Regular.ttf") && \
    (curl -fsSL -o "Modak-Regular.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/modak/Modak-Regular.ttf" || echo "font missing: modak/Modak-Regular.ttf") && \
    (curl -fsSL -o "Amita-Bold.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/amita/Amita-Bold.ttf" || echo "font missing: amita/Amita-Bold.ttf") && \
    (curl -fsSL -o "Baloo2[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/baloo2/Baloo2%5Bwght%5D.ttf" || echo "font missing: baloo2/Baloo2[wght].ttf") && \
    (curl -fsSL -o "BalooThambi2[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/baloothambi2/BalooThambi2%5Bwght%5D.ttf" || echo "font missing: baloothambi2/BalooThambi2[wght].ttf") && \
    (curl -fsSL -o "Catamaran[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/catamaran/Catamaran%5Bwght%5D.ttf" || echo "font missing: catamaran/Catamaran[wght].ttf") && \
    (curl -fsSL -o "BalooTamma2[wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/balootamma2/BalooTamma2%5Bwght%5D.ttf" || echo "font missing: balootamma2/BalooTamma2[wght].ttf") && \
    (curl -fsSL -o "AnekKannada[wdth,wght].ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/anekkannada/AnekKannada%5Bwdth,wght%5D.ttf" || echo "font missing: anekkannada/AnekKannada[wdth,wght].ttf") && \
    fc-cache -f
RUN pip3 install --no-cache-dir --break-system-packages numpy==1.26.4 opencv-python-headless==4.10.0.84 || echo "OpenCV missing: lyrics will avoid faces less well"
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm install --no-audit --no-fund
COPY . .
# OpenCV's YuNet face model (MIT licence); without it faces.py uses OpenCV's built-in finder
RUN curl -fsSL -o scripts/face_yunet.onnx "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx" || echo "face model missing"
# Google Fonts sometimes answers badly from the VM: try the build up to 3 times.
RUN npm run build || (sleep 15 && npm run build) || (sleep 30 && npm run build)
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
# data/ (settings, connections), storage/ (videos) and inbox/ are mounted from the VM.
CMD ["npm", "start"]
