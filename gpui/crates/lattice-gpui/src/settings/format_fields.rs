//! Settings › Editor & builds' line and indent widths for latexindent.

use gpui::{App, AppContext as _, Context, Entity, Focusable as _, Subscription, Window};
use gpui_kit::component::input::{InputEvent, InputState};
use lattice_settings::{FORMAT_INDENT_WIDTH_RANGE, FORMAT_LINE_WIDTH_RANGE, FormatSettings};

use super::dialog::SettingsDialog;

pub(super) struct FormatFields {
    pub line_width: Entity<InputState>,
    pub indent_width: Entity<InputState>,
}

impl FormatFields {
    pub(super) fn new(
        settings: &FormatSettings,
        window: &mut Window,
        cx: &mut Context<SettingsDialog>,
    ) -> Self {
        let mut input = |value: u32, cx: &mut Context<SettingsDialog>| {
            let value = value.to_string();
            cx.new(|cx| {
                let mut state = InputState::new(window, cx);
                state.set_value(value, window, cx);
                state
            })
        };
        Self {
            line_width: input(settings.line_width, cx),
            indent_width: input(settings.indent_width, cx),
        }
    }

    pub(super) fn subscribe(&self, cx: &mut Context<SettingsDialog>) -> Vec<Subscription> {
        let mut number =
            |input: &Entity<InputState>, range: (u32, u32), field: fn(&mut FormatSettings, u32)| {
                let input = input.clone();
                cx.subscribe(&input, move |_, input, event: &InputEvent, cx| {
                    if let InputEvent::Change = event
                        && let Ok(value) = input.read(cx).value().trim().parse::<u32>()
                    {
                        let (minimum, maximum) = range;
                        let value = value.clamp(minimum, maximum);
                        super::update(cx, move |settings| field(&mut settings.format, value));
                    }
                })
            };
        vec![
            number(
                &self.line_width,
                FORMAT_LINE_WIDTH_RANGE,
                |format, value| {
                    format.line_width = value;
                },
            ),
            number(
                &self.indent_width,
                FORMAT_INDENT_WIDTH_RANGE,
                |format, value| {
                    format.indent_width = value;
                },
            ),
        ]
    }

    pub(super) fn sync(&self, format: &FormatSettings, window: &mut Window, cx: &mut App) {
        for (state, value) in [
            (&self.line_width, format.line_width),
            (&self.indent_width, format.indent_width),
        ] {
            let text = value.to_string();
            if !state.read(cx).focus_handle(cx).is_focused(window) && state.read(cx).value() != text
            {
                state.update(cx, |input, cx| input.set_value(text, window, cx));
            }
        }
    }
}
