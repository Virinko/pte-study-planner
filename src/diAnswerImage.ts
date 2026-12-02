export const localDiImageKey = (version: string) => `pte-di-image:${version}`;

const MAX_IMAGE_SIDE = 2000;
const MAX_BASE64_LENGTH = 1024 * 1024;

export async function prepareDiAnswerImage(file: File) {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('请选择 JPG、PNG、WebP 等图片文件。');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('浏览器无法处理这张图片。');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.94, 0.82, 0.65]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.startsWith('data:image/jpeg;base64,') && dataUrl.split(',')[1].length <= MAX_BASE64_LENGTH) return dataUrl;
    }
    throw new Error('图片过大，请裁剪后再上传。');
  } finally {
    URL.revokeObjectURL(url);
  }
}
