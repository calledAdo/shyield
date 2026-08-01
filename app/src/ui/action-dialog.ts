import { CONFIG } from "../config.js";
import { actionController, type ActionController, type ActionHandle, type ActionSnapshot } from "./action-controller.js";
import { renderIcons } from "./icons.js";

export interface ActionFormOptions {
  title: string;
  description: string;
  content: Node | readonly Node[];
  submitLabel: string;
  trigger: HTMLButtonElement;
  onSubmit(handle: ActionHandle): void | Promise<void>;
}

export interface ActionPanelOptions {
  title: string;
  description: string;
  content: Node | readonly Node[];
  trigger: HTMLButtonElement;
}

const PHASE_ICONS: Record<ActionSnapshot["phase"], string> = {
  input: "arrow-right",
  preparing: "loader-circle",
  wallet: "wallet",
  confirming: "loader-circle",
  complete: "check",
  failed: "x",
};

function show(dialog: HTMLDialogElement): void {
  if (dialog.hasAttribute("open")) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

function close(dialog: HTMLDialogElement): void {
  if (typeof dialog.close === "function" && dialog.hasAttribute("open")) dialog.close();
  else dialog.removeAttribute("open");
}

export class ActionDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly title: HTMLElement;
  private readonly status: HTMLElement;
  private readonly icon: HTMLElement;
  private readonly body: HTMLElement;
  private readonly controls: HTMLElement;
  private readonly statusBar: HTMLElement;
  private readonly statusBarTitle: HTMLElement;
  private readonly statusBarDetail: HTMLElement;
  private readonly unsubscribe: () => void;
  private active: ActionFormOptions | ActionPanelOptions | undefined;

  constructor(private readonly root: ParentNode, private readonly controller: ActionController = actionController) {
    const dialog = root.querySelector<HTMLDialogElement>("#action-dialog");
    const title = root.querySelector<HTMLElement>("#action-dialog-title");
    const status = root.querySelector<HTMLElement>("#action-dialog-status");
    const icon = root.querySelector<HTMLElement>("#action-dialog-icon");
    const body = root.querySelector<HTMLElement>("#action-dialog-body");
    const controls = root.querySelector<HTMLElement>("#action-dialog-controls");
    const statusBar = root.querySelector<HTMLElement>("#action-status-bar");
    const statusBarTitle = root.querySelector<HTMLElement>("#action-status-title");
    const statusBarDetail = root.querySelector<HTMLElement>("#action-status-detail");
    if (!dialog || !title || !status || !icon || !body || !controls || !statusBar || !statusBarTitle || !statusBarDetail) {
      throw new Error("Missing global action surface");
    }
    this.dialog = dialog;
    this.title = title;
    this.status = status;
    this.icon = icon;
    this.body = body;
    this.controls = controls;
    this.statusBar = statusBar;
    this.statusBarTitle = statusBarTitle;
    this.statusBarDetail = statusBarDetail;
    this.unsubscribe = controller.subscribe((snapshot) => this.render(snapshot));
    this.dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      if (this.controller.snapshot?.dismissible) this.controller.dismiss();
    });
    this.statusBar.querySelector<HTMLButtonElement>("[data-action-restore]")?.addEventListener("click", () => this.controller.restore());
    this.render(controller.snapshot);
  }

  openForm(options: ActionFormOptions): string {
    this.active = options;
    try {
      return this.controller.openForm({ title: options.title, detail: options.description });
    } catch (error) {
      this.active = undefined;
      throw error;
    }
  }

  openPanel(options: ActionPanelOptions): string {
    this.active = options;
    try {
      return this.controller.openForm({ title: options.title, detail: options.description });
    } catch (error) {
      this.active = undefined;
      throw error;
    }
  }

  destroy(): void {
    this.unsubscribe();
  }

  private render(snapshot: Readonly<ActionSnapshot> | undefined): void {
    if (!snapshot) {
      close(this.dialog);
      this.statusBar.hidden = true;
      if (this.active) {
        this.setTriggerBusy(this.active.trigger, false);
        this.active.trigger.focus();
      }
      this.active = undefined;
      return;
    }

    this.title.textContent = snapshot.title;
    this.status.textContent = snapshot.detail;
    this.statusBarTitle.textContent = snapshot.title;
    this.statusBarDetail.textContent = snapshot.detail;
    this.renderIcon(snapshot.phase);

    if (snapshot.minimized) {
      close(this.dialog);
      this.statusBar.hidden = false;
      return;
    }

    this.statusBar.hidden = true;
    show(this.dialog);
    this.body.replaceChildren();
    this.controls.replaceChildren();
    if (snapshot.phase === "input") this.renderForm();
    else this.renderProgress(snapshot);
    if (snapshot.phase === "failed" && this.active) this.setTriggerBusy(this.active.trigger, false);
    renderIcons(this.dialog);
  }

  private renderIcon(phase: ActionSnapshot["phase"]): void {
    const icon = document.createElement("i");
    icon.dataset.lucide = PHASE_ICONS[phase];
    this.icon.replaceChildren(icon);
    this.icon.dataset.phase = phase;
  }

  private renderForm(): void {
    if (!this.active) return;
    if (!("submitLabel" in this.active)) {
      const content = this.active.content instanceof Node ? [this.active.content] : [...this.active.content];
      this.body.append(...content);
      this.controls.append(this.dismissButton("Close"));
      queueMicrotask(() => this.body.querySelector<HTMLElement>("button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href]")?.focus());
      return;
    }
    const form = document.createElement("form");
    form.id = "action-form";
    const content = this.active.content instanceof Node ? [this.active.content] : [...this.active.content];
    form.append(...content);
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "button primary";
    submit.textContent = this.active.submitLabel;
    form.append(submit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.submit();
    });
    this.body.append(form);
    this.controls.append(this.dismissButton("Cancel"));
  }

  private renderProgress(snapshot: Readonly<ActionSnapshot>): void {
    if (snapshot.steps?.length) {
      const list = document.createElement("ol");
      list.className = "action-step-list";
      snapshot.steps.forEach((step) => {
        const item = document.createElement("li");
        item.dataset.state = step.state;
        const icon = document.createElement("i");
        icon.dataset.lucide = step.state === "complete" ? "check" : step.state === "failed" ? "x" : "loader-circle";
        const label = document.createElement("span");
        label.textContent = step.label;
        item.append(icon, label);
        if (step.hash) {
          const link = document.createElement("a");
          link.href = `${CONFIG.explorerBaseUrl}/tx/${step.hash}`;
          link.dataset.actionExplorer = "";
          link.target = "_blank";
          link.rel = "noreferrer";
          link.setAttribute("aria-label", `View ${step.label} on Sepolia`);
          const external = document.createElement("i");
          external.dataset.lucide = "external-link";
          link.append(external);
          item.append(link);
        }
        list.append(item);
      });
      this.body.append(list);
    } else if (snapshot.hash) {
      const explorer = document.createElement("a");
      explorer.className = "action-explorer-link";
      explorer.dataset.actionExplorer = "";
      explorer.href = `${CONFIG.explorerBaseUrl}/tx/${snapshot.hash}`;
      explorer.target = "_blank";
      explorer.rel = "noreferrer";
      explorer.append("View on Sepolia ");
      const icon = document.createElement("i");
      icon.dataset.lucide = "external-link";
      explorer.append(icon);
      this.body.append(explorer);
    }
    if (snapshot.phase === "confirming" && snapshot.hash) {
      const minimize = document.createElement("button");
      minimize.type = "button";
      minimize.className = "button quiet";
      minimize.dataset.actionMinimize = "";
      minimize.textContent = "Minimize";
      minimize.addEventListener("click", () => this.controller.minimize());
      this.controls.append(minimize);
    }
    if (snapshot.phase === "failed" && !snapshot.hash && this.active && "onSubmit" in this.active) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "button primary";
      edit.dataset.actionEdit = "";
      edit.textContent = "Edit details";
      edit.addEventListener("click", () => this.controller.edit(snapshot.id, this.active!.description));
      this.controls.append(edit);
    }
    if (snapshot.dismissible) this.controls.append(this.dismissButton("Dismiss"));
  }

  private dismissButton(label: string): HTMLButtonElement {
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "button quiet";
    dismiss.dataset.actionDismiss = "";
    dismiss.textContent = label;
    dismiss.addEventListener("click", () => this.controller.dismiss());
    return dismiss;
  }

  private submit(): void {
    const snapshot = this.controller.snapshot;
    if (!snapshot || !this.active || !("onSubmit" in this.active)) return;
    const handle = this.controller.begin(snapshot.id);
    this.setTriggerBusy(this.active.trigger, true);
    try {
      void Promise.resolve(this.active.onSubmit(handle)).catch((error) => handle.fail(error));
    } catch (error) {
      handle.fail(error);
    }
  }

  private setTriggerBusy(trigger: HTMLButtonElement, busy: boolean): void {
    trigger.disabled = busy;
    if (busy) trigger.setAttribute("aria-busy", "true");
    else trigger.removeAttribute("aria-busy");
  }
}

export function bindActionDialog(root: ParentNode, controller: ActionController = actionController): ActionDialog | undefined {
  return root.querySelector("#action-dialog") ? new ActionDialog(root, controller) : undefined;
}
