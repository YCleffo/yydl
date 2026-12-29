// Local inference only. No filenames, account data or network. The worker
// supplies checked model bytes once, then up to eight seconds of mono PCM.
use std::io::{self, BufWriter, Read, Write};
use tinyasr::{Files, Models, Transcription, lid::{Model, Mode}};

fn samples(bytes: &[u8]) -> Result<Vec<f32>, &'static str> {
    if bytes.len() % 4 != 0 || bytes.is_empty() || bytes.len() > 8 * 16_000 * 4 {
        return Err("invalid frame");
    }
    bytes.chunks_exact(4).map(|b| {
        let value = f32::from_le_bytes(b.try_into().unwrap());
        if value.is_finite() { Ok(value) } else { Err("invalid sample") }
    }).collect()
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = io::stdin().lock();
    let mut output = BufWriter::new(io::stdout().lock());
    let threads = (std::thread::available_parallelism().map_or(1, |n| n.get()) / 3).clamp(1, 4);
    let (mut vad, mut detector, mut decoder) = (Vec::new(), None::<Model>, None::<Models>);
    // Two ASCII command bytes and a little-endian byte count. A blank line
    // ends each reply. Closing the parent's input pipe ends the process.
    let mut header = [0u8; 6];
    while input.read_exact(&mut header).is_ok() {
        let command = &header[..2];
        let length = u32::from_le_bytes(header[2..].try_into().unwrap()) as usize;
        let limit = match command {
            b"VD" | b"ID" => 8 << 20,
            b"AS" => 48 << 20,
            b"??" | b"ru" | b"uk" | b"en" | b"hy" => 8 * 16_000 * 4,
            _ => return Err("unsupported request".into()),
        };
        if length == 0 || length > limit { return Err("invalid size".into()); }
        let mut data = vec![0u8; length];
        input.read_exact(&mut data)?;
        match command {
            b"VD" => vad = data,
            b"ID" => {
                let mut lid = Model::from_bytes(&data)?;
                lid.set_vad(&vad)?;
                lid.set_threads(threads);
                detector = Some(lid);
            }
            b"AS" => {
                drop(decoder.take());
                let mut model = Models::load(Files { asr: &data, vad: &vad })?;
                model.set_threads(threads);
                decoder = Some(model);
            }
            b"??" => {
                let lid = detector.as_ref().ok_or("missing detector")?;
                let voice = lid.speech(&samples(&data)?).ok_or("missing VAD")?;
                if voice.len() >= 16_000 {
                    let scores = lid.predict_parallel(&voice, Mode::Fast);
                    let (language, score) = lid.top(&scores, 1)[0];
                    writeln!(output, "{}\t{}\t{}", voice.len(), score, language)?;
                }
            }
            code => {
                let model = decoder.as_ref().ok_or("missing decoder")?;
                let mut file = Transcription::new(model, std::str::from_utf8(code)?, 1)?;
                file.push(&samples(&data)?);
                file.finish();
                for word in file.flatten() {
                    let text = word.text.replace(['\t', '\n', '\r'], " ");
                    writeln!(output, "{}\t{}\t{}", word.start, word.end, text)?;
                }
            }
        }
        writeln!(output)?;
        output.flush()?;
    }
    Ok(())
}
