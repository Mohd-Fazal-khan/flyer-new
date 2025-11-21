import React, { useRef, useState } from "react";
import Tesseract from "tesseract.js";

export default function App() {
  const imgRef = useRef(null);
  const containerRef = useRef(null);
  const [extractedText, setExtractedText] = useState("");
  const [loading, setLoading] = useState(false);

  // Box coordinates
  const box = {
    x: 100,
    y: 150,
    width: 200,
    height: 120,
  };

  const extractText = async () => {
    setLoading(true);
    setExtractedText("");

    const img = imgRef.current;

    // Canvas for cropping
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");

    canvas.width = box.width;
    canvas.height = box.height;

    ctx.drawImage(
      img,
      box.x,
      box.y,
      box.width,
      box.height,
      0,
      0,
      box.width,
      box.height
    );

    const croppedDataURL = canvas.toDataURL("image/png");

    // OCR
    const result = await Tesseract.recognize(croppedDataURL, "eng", {
      logger: (m) => console.log(m),
    });

    setExtractedText(result.data.text);
    setLoading(false);
  };

  return (
    <div style={{ padding: 20 }}>
      <h2>React OCR With Highlighted Box</h2>

      <div
        ref={containerRef}
        style={{ position: "relative", display: "inline-block" }}
      >
        {/* MAIN IMAGE */}
        <img
          ref={imgRef}
          src="https://textintoimages.com/static/e88d4f7b6a7a8cecfe49653c4e6a1267/547b8/Picture-With-Text.png"
          style={{ width: 300, display: "block" }}
          alt="demo"
        />

        {/* 🔥 BORDER BOX */}
        <div
          style={{
            position: "absolute",
            left: box.x * (300 / 600),     // scaled for display width 300
            top: box.y * (300 / 600),
            width: box.width * (300 / 600),
            height: box.height * (300 / 600),
            border: "2px solid red",
            pointerEvents: "none",
          }}
        />
      </div>

      <div style={{ marginTop: 20 }}>
        <button onClick={extractText}>Extract Text From Box</button>
      </div>

      <h3>Coordinates:</h3>
      <pre>{JSON.stringify(box, null, 2)}</pre>

      <h3>Extracted Text:</h3>
      {loading ? <p>Processing…</p> : <pre>{extractedText}</pre>}
    </div>
  );
}
