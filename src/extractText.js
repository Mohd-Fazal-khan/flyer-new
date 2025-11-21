export const extractTextFromImage = async (base64Img) => {
  const GEMINI_API_KEY = "";

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-pro-vision:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: "Extract text only. Do NOT describe the image." },
              {
                inline_data: {
                  mime_type: "image/png",
                  data: base64Img.split(",")[1]
                }
              }
            ]
          }
        ]
      }),
    }
  );

  const data = await response.json();
  return data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
};
