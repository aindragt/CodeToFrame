const button = document.getElementById("capture");
const status = document.getElementById("status");

function show(text, bad = false) {
  status.textContent = text;
  status.classList.toggle("bad", bad);
}

button.addEventListener("click", async () => {
  button.disabled = true;
  show("mengambil halaman…");
  try {
    const response = await chrome.runtime.sendMessage({
      type: "capture-request",
      options: {},
    });

    if (!response) {
      show("tidak ada balasan dari halaman", true);
      return;
    }
    if (!response.ok) {
      show(response.error ?? "gagal", true);
      return;
    }

    const bits = [`${response.elements} elemen`];
    if (response.text) bits.push(`${response.text} teks`);
    if (response.rects) bits.push(`${response.rects} kotak`);
    if (response.truncated) bits.push("terpotong");
    show(bits.join(" · ") + " — buka Figma dan tekan Ctrl+V");
  } catch (e) {
    show(String(e.message ?? e), true);
  } finally {
    button.disabled = false;
  }
});
