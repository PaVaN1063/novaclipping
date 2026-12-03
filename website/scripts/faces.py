"""Faces in a part of a video, about 2 checks a second (lyric clips keep their words off faces).

    python3 faces.py <video> <start seconds> <duration seconds>

Prints {"w": width, "h": height, "frames": [{"t": seconds into the part, "b": [[x, y, w, h], ...]}]}
with boxes as fractions of the frame. Uses OpenCV's YuNet model when it is installed next to
this script (face_yunet.onnx), else OpenCV's built-in frontal face finder.
"""
import json
import os
import subprocess
import sys

import cv2
import numpy as np

STEP = 0.5  # seconds between checks
SMALL = 480  # frames are checked at this width


def video_size(src):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
         "-of", "json", src], capture_output=True, text=True, timeout=60).stdout
    st = json.loads(out or "{}").get("streams", [{}])[0]
    return int(st.get("width") or 0), int(st.get("height") or 0)


def main():
    src, start, dur = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
    w, h = video_size(src)
    if not w or not h:
        print(json.dumps({"w": 0, "h": 0, "frames": []}))
        return
    sw = SMALL
    sh = max(2, int(round(h * SMALL / w / 2)) * 2)
    # ffmpeg hands over small frames 2 times a second (it also applies any rotation)
    p = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-ss", f"{start:.2f}", "-t", f"{dur:.2f}", "-i", src,
         "-vf", f"fps={1 / STEP},scale={sw}:{sh}", "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    model = os.path.join(os.path.dirname(os.path.abspath(__file__)), "face_yunet.onnx")
    yunet = None
    if os.path.exists(model):
        try:
            yunet = cv2.FaceDetectorYN.create(model, "", (sw, sh), 0.6, 0.3, 50)
        except Exception:  # an older OpenCV that can't read the model
            yunet = None
    haar = None if yunet else cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    frames = []
    size = sw * sh * 3
    i = 0
    while True:
        raw = p.stdout.read(size)
        if len(raw) < size:
            break
        img = np.frombuffer(raw, np.uint8).reshape(sh, sw, 3)
        boxes = []
        if yunet is not None:
            _, found = yunet.detect(img)
            for f in found if found is not None else []:
                x, y, bw, bh = (float(v) for v in f[:4])
                boxes.append([x / sw, y / sh, bw / sw, bh / sh])
        else:
            gray = cv2.equalizeHist(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY))
            for (x, y, bw, bh) in haar.detectMultiScale(gray, 1.1, 5, minSize=(max(20, sw // 24), max(20, sw // 24))):
                boxes.append([x / sw, y / sh, bw / sw, bh / sh])
        frames.append({"t": round(i * STEP, 2), "b": [[round(v, 4) for v in b] for b in boxes]})
        i += 1
    p.wait()
    print(json.dumps({"w": w, "h": h, "frames": frames}))


if __name__ == "__main__":
    main()
