// Address of the ArtifyAD detection service. Written by online/build.py.
const ARTIFYAD_SERVER = 'https://furiouscat-artifyad.hf.space';

// The online service accepts pictures only as data, never as web addresses, so
// a picture known by its address is downloaded by the extension first.
async function artifyadAsData(src){
  if(!src || src.startsWith('data:')) return src;
  const r = await fetch(src, { credentials: 'omit' });
  if(!r.ok) throw new Error('could not read image');
  const blob = await r.blob();
  return await new Promise((res, rej) => {
    const f = new FileReader();
    f.onload = () => res(f.result); f.onerror = () => rej(new Error('could not read image'));
    f.readAsDataURL(blob);
  });
}
