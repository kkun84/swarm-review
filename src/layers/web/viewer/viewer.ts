import { Schema } from "effect"
import { Component, Head, type Renderer } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { TopBar } from "./header.ts"
import { Panes } from "./panes.ts"
import { parseOnce } from "./parse-once.ts"
import { Reason } from "./parts.ts"
import { Language, TEXTS, type Texts } from "./texts.ts"
import {
  AuthorBox,
  canRespondTo,
  copied,
  CopyTarget,
  CopyText,
  EMPTY,
  ExpireCopyNotice,
  hasUnsaved,
  isEmpty,
  isLoaded,
  KeepButton,
  LeaveGuard,
  load,
  onLoaded,
  OpenAnotherButton,
  pageTitle,
  PasteBox,
  ReadClipboard,
  respond,
  StampReply,
  Title,
  ViewerMessage,
  ViewerModel,
  type Loaded,
  type Model
} from "./viewer-model.ts"

const INTRO = "paste-intro"
const INVALID = "paste-invalid"

const Start = (h: Html.H<typeof ViewerMessage.Type>, texts: Texts, model: Extract<Model, { readonly _tag: "Empty" }>) =>
  h.main.class("start").children(
    h.h1(texts.title),
    h.div.attr("id", INTRO).children(h.p(texts.intro), h.p.class("hint").children(texts.howToCopy)),
    h.div
      .class("actions")
      .children(
        h.button.class("primary").attrs({ type: "button" }).on("click", ViewerMessage.ClickedReadClipboard()).children(texts.pasteClipboard)
      ),
    model.clipboardFailed && h.p.attr("role", "alert").children(texts.clipboardFailed),
    h.form
      .class("paste")
      .on("submit", ViewerMessage.SubmittedPaste())
      .children(
        h.label(
          texts.pasteLabel,
          h.textarea
            .ref(PasteBox)
            .attrs({
              rows: "8",
              spellcheck: "false",
              autocomplete: "off",
              autocapitalize: "off",
              "aria-describedby": model.invalid === null ? INTRO : `${INVALID} ${INTRO}`,
              "aria-invalid": model.invalid === null ? undefined : "true"
            })
            .value(model.pasted)
            .on("input", ({ value }) => ViewerMessage.UpdatedPaste({ text: value }))
        ),
        model.invalid !== null && h.p.attrs({ id: INVALID, role: "alert" }).children(texts.invalid, Reason(h, model.invalid)),
        h.div.class("actions").children(
          h.button
            .attrs({ type: "submit" })
            .disabled(model.pasted.trim() === "")
            .children(texts.showPasted)
        )
      )
  )

const Review = (h: Html.H<typeof ViewerMessage.Type>, texts: Texts, model: Loaded) => {
  const parsed = parseOnce(model.text)

  if (!parsed.ok) return h.p.attr("role", "alert").children(texts.invalid, Reason(h, parsed.reason))

  return h.div.class("shell").children(TopBar(h, texts, parsed.run, model), Panes(h, texts, parsed.run, model))
}

const focus = <N extends HTMLElement>(ref: Renderer.Ref<N>) => HtmlCommand.focus(ref, () => Component.noop)

const focusShown = (model: Model) => (isLoaded(model) ? focus(Title) : focus(PasteBox))

export const Viewer = Html.component({
  name: "ReviewdeskViewer",
  props: Schema.Struct({ language: Language }),
  model: ViewerModel,
  message: ViewerMessage
}).make({
  init: () => EMPTY,
  update: {
    UpdatedPaste: ($, { text }) => (isEmpty($.model) ? { ...$.model, pasted: text, clipboardFailed: false } : $.model),
    SubmittedPaste: ($) => {
      if (!isEmpty($.model)) return $.model

      const shown = load($.model.pasted)

      return $.set(shown).run(focusShown(shown))
    },
    ClickedReadClipboard: ($) => (isEmpty($.model) ? $.run(ReadClipboard.make()) : $.model),
    ReadClipboard: ($, { text }) => {
      if (!isEmpty($.model)) return $.model

      const shown = load(text)

      return $.set(shown).run(focusShown(shown))
    },
    FailedReadClipboard: ($) => (isEmpty($.model) ? { ...$.model, clipboardFailed: true } : $.model),
    SelectedFile: ($, { index }) => onLoaded($.model, (loaded) => ({ ...loaded, selected: index })),
    UpdatedAuthor: ($, { name }) => onLoaded($.model, (loaded) => ({ ...loaded, author: name })),
    ClickedEnterAuthor: ($) => $.run(focus(AuthorBox)),
    UpdatedReply: ($, { guid, text }) => onLoaded($.model, (loaded) => ({ ...loaded, drafts: { ...loaded.drafts, [guid]: text } })),
    ClickedRespond: ($, { guid, action }) => (canRespondTo($.model, guid, action) ? $.run(StampReply.make({ guid, action })) : $.model),
    Stamped: ($, { guid, action, id, time }) => onLoaded($.model, (loaded) => respond(loaded, guid, action, { id, time })),
    ClickedCopy: ($, { target }) => (isLoaded($.model) ? $.run(CopyText.make({ text: copied($.model.text, target), target })) : $.model),
    Copied: ($, { target }) =>
      isLoaded($.model)
        ? $.set({
            ...$.model,
            copy: { target, result: "copied" },
            unsaved: $.model.unsaved && !CopyTarget.is("Result")(target)
          }).run(ExpireCopyNotice.make())
        : $.model,
    FailedCopy: ($, { target }) => onLoaded($.model, (loaded) => ({ ...loaded, copy: { target, result: "failed" } })),
    ExpiredCopyNotice: ($) => onLoaded($.model, (loaded) => (loaded.copy?.result === "copied" ? { ...loaded, copy: null } : loaded)),
    ClickedOpenAnother: ($) =>
      isLoaded($.model) && hasUnsaved($.model)
        ? $.set({ ...$.model, discarding: true }).run(focus(KeepButton))
        : $.set(EMPTY).run(focus(PasteBox)),
    ClickedDiscard: ($) => $.set(EMPTY).run(focus(PasteBox)),
    ClickedKeep: ($) => (isLoaded($.model) ? $.set({ ...$.model, discarding: false }).run(focus(OpenAnotherButton)) : $.model)
  },
  subscriptions: ({ model }) => [isLoaded(model) && hasUnsaved(model) && LeaveGuard],
  head: ({ model, props }) => [Head.title(pageTitle(TEXTS[props.language], model))],
  view: (h, model) => {
    const texts = TEXTS[h.props.language]

    return ViewerModel.match(model, {
      Empty: (empty) => Start(h, texts, empty),
      Loaded: (loaded) => Review(h, texts, loaded)
    })
  }
})
