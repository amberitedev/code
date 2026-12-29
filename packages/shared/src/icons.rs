//! The colours of an icon made in the icon editor.

rsfx::import!({ IconBackground } from "@amberite/contracts/icons");

/// An [`IconBackground`] with its colors parsed into RGB components.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum IconColors {
    Color([u8; 3]),
    LinearTopDownGradient {
        top_color: [u8; 3],
        bottom_color: [u8; 3],
    },
}

#[derive(thiserror::Error, Debug, Eq, PartialEq)]
#[error("icon background must be a hexadecimal color")]
pub struct InvalidColor;

pub fn icon_colors(
    background: &IconBackground,
) -> Result<IconColors, InvalidColor> {
    Ok(match background {
        IconBackground::Color { value } => {
            IconColors::Color(parse_hex_color(value)?)
        }
        IconBackground::LinearTopDownGradient {
            top_color,
            bottom_color,
        } => IconColors::LinearTopDownGradient {
            top_color: parse_hex_color(top_color)?,
            bottom_color: parse_hex_color(bottom_color)?,
        },
    })
}

fn parse_hex_color(value: &str) -> Result<[u8; 3], InvalidColor> {
    let hex = value
        .strip_prefix('#')
        .filter(|hex| {
            hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
        .ok_or(InvalidColor)?;
    let color = u32::from_str_radix(hex, 16).map_err(|_| InvalidColor)?;
    Ok([(color >> 16) as u8, (color >> 8) as u8, color as u8])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn colors(value: &str) -> Result<IconColors, InvalidColor> {
        icon_colors(&IconBackground::Color {
            value: value.to_string(),
        })
    }

    #[test]
    fn reads_a_background_s_colors() {
        assert_eq!(colors("#c78aff"), Ok(IconColors::Color([199, 138, 255])));
        assert_eq!(colors("purple"), Err(InvalidColor));
        assert_eq!(colors("#+12345"), Err(InvalidColor));
        assert_eq!(
            icon_colors(&IconBackground::LinearTopDownGradient {
                top_color: "#D62E63".to_string(),
                bottom_color: "#F95C62".to_string(),
            }),
            Ok(IconColors::LinearTopDownGradient {
                top_color: [214, 46, 99],
                bottom_color: [249, 92, 98],
            })
        );
    }
}
