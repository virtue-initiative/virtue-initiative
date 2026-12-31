use std::sync::{Arc, OnceLock};

use crate::{BoundingBox, OcrError, OcrOptions, OcrResult, TextRegion};

type RecognizeFn = Arc<dyn Fn(&[u8], Option<&str>) -> Result<String, OcrError> + Send + Sync>;
static OCR_FN: OnceLock<RecognizeFn> = OnceLock::new();

/// Register the OCR implementation for Android. Must be called before any
/// `ScreenshotOCR::detect()` — typically from JNI init.
pub fn register_recognize_fn<F>(f: F)
where
    F: Fn(&[u8], Option<&str>) -> Result<String, OcrError> + Send + Sync + 'static,
{
    let _ = OCR_FN.set(Arc::new(f));
}

pub struct ScreenshotOCR {
    language: Option<String>,
}

impl ScreenshotOCR {
    pub fn new(options: OcrOptions) -> Result<Self, OcrError> {
        Ok(Self {
            language: options.language,
        })
    }

    pub fn detect(&self, image: &[u8]) -> Result<OcrResult, OcrError> {
        let f = OCR_FN.get().ok_or_else(|| {
            OcrError::Init(
                "no OCR provider registered; call virtue_text_detection::android::register_recognize_fn at startup".into()
            )
        })?;
        let output = f(image, self.language.as_deref())?;
        parse_records(&output)
    }
}

/// Parses one `text|left|top|right|bottom` record per line. A record that can't be parsed fails
/// the whole read, since skipping it would leave its word in the picture (CLIENT-019).
fn parse_records(output: &str) -> Result<OcrResult, OcrError> {
    let mut regions = Vec::new();
    let mut text_lines = Vec::new();
    for record in output.split('\n') {
        if record.is_empty() {
            continue;
        }
        let (text, [left, top, right, bottom]) = parse_record(record).ok_or_else(|| {
            // The record holds on-screen text, so it stays out of the message.
            OcrError::Recognition("a recognized word's record could not be parsed".into())
        })?;
        text_lines.push(text.to_string());
        regions.push(TextRegion {
            text: text.to_string(),
            bounding_box: BoundingBox {
                x: left,
                y: top,
                width: right - left,
                height: bottom - top,
            },
        });
    }
    Ok(OcrResult {
        regions,
        text: text_lines.join("\n"),
    })
}

/// Splits from the right, since the word itself may contain `|`.
fn parse_record(record: &str) -> Option<(&str, [f32; 4])> {
    let mut parts = record.rsplitn(5, '|');
    let mut edge = || parts.next()?.parse::<i32>().ok().map(|v| v as f32);
    let (bottom, right, top, left) = (edge()?, edge()?, edge()?, edge()?);
    Some((parts.next()?, [left, top, right, bottom]))
}

#[cfg(test)]
// CLIENT-019: Android OCR records are `text|left|top|right|bottom`, supplied by a registered engine.
mod tests {
    use super::*;

    #[test]
    fn parse_empty() {
        let r = parse_records("").unwrap();
        assert!(r.regions.is_empty());
    }

    #[test]
    fn parse_single_region() {
        let r = parse_records("hello|10|20|110|40").unwrap();
        assert_eq!(r.regions.len(), 1);
        assert_eq!(r.regions[0].text, "hello");
        assert_eq!(r.regions[0].bounding_box.x, 10.0);
        assert_eq!(r.regions[0].bounding_box.width, 100.0);
        assert_eq!(r.text, "hello");
    }

    #[test]
    fn detect_with_mock_provider() {
        register_recognize_fn(|_image, _lang| Ok("foo|0|0|50|10".to_string()));
        let ocr = ScreenshotOCR::new(OcrOptions::default()).unwrap();
        let r = ocr.detect(&[]).unwrap();
        assert_eq!(r.regions[0].text, "foo");
    }

    // CLIENT-019: a word containing `|` keeps all of its text and its box.
    #[test]
    fn a_word_containing_a_pipe_keeps_its_box() {
        for word in ["a|b", "|", "|x", "x|"] {
            let r = parse_records(&format!("{word}|10|20|110|40")).unwrap();
            assert_eq!(r.regions.len(), 1, "{word}");
            assert_eq!(r.regions[0].text, word);
            let expected = BoundingBox {
                x: 10.0,
                y: 20.0,
                width: 100.0,
                height: 20.0,
            };
            assert_eq!(r.regions[0].bounding_box, expected);
        }
    }

    // CLIENT-019: a record that can't be parsed fails the whole read, so no box is left out
    // without anyone knowing. A newline inside a word breaks its record this way.
    #[test]
    fn a_broken_record_is_a_failure() {
        for broken in [
            "word|1|2|3",
            "word",
            "word|1|2|3|",
            "word|1|two|3|4",
            "new\nline|1|2|3|4",
        ] {
            let output = format!("fine|1|2|3|4\n{broken}");
            assert!(parse_records(&output).is_err(), "{broken:?}");
        }
    }
}
