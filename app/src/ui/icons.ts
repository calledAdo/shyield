import { createIcons, ArrowRight, Check, Clock3, Copy, ExternalLink, Eye, EyeOff, LoaderCircle, Menu, Minus, ShieldCheck, Smartphone, Wallet, X } from "lucide";

export function renderIcons(_root: ParentNode = document): void {
  createIcons({
    icons: { ArrowRight, Check, Clock3, Copy, ExternalLink, Eye, EyeOff, LoaderCircle, Menu, Minus, ShieldCheck, Smartphone, Wallet, X },
    attrs: { "aria-hidden": "true", width: "18", height: "18" },
  });
}
