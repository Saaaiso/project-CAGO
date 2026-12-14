from pathlib import Path
from PIL import Image

W, H = 1600, 900
BG = (243, 247, 238)  # светлый фон как в интерфейсе

for p in Path("docs/screenshots").glob("*.png"):
    img = Image.open(p).convert("RGB")
    img.thumbnail((W, H), Image.LANCZOS)
    canvas = Image.new("RGB", (W, H), BG)
    canvas.paste(img, ((W - img.width) // 2, (H - img.height) // 2))
    canvas.save(p, optimize=True)
    print("ok", p.name)