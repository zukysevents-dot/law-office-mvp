"use client";

import { ChevronDown } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { Field, TextInput } from "@/components/form-field";
import { filterSelectOptions, type SelectOption } from "@/lib/searchable-select";
import { cn } from "@/lib/utils";

// Víc řádků se nevykresluje (případů bývá přes tisíc) — zbytek najde hledání.
const MAX_ROWS = 100;

type SearchableSelectProps = {
  /** Jméno odesílaného pole (skrytý input nese hodnotu vybrané volby). */
  name?: string;
  options: SelectOption[];
  /** Řízený režim (s onChange); jinak se pole řídí defaultValue. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  /** Text prázdné volby "" (placeholder a první řádek seznamu). Bez něj výběr zrušit nejde. */
  emptyLabel?: string;
  required?: boolean;
  /** Přístupný název pole — stejný text jako viditelný popisek. */
  ariaLabel: string;
  className?: string;
};

/**
 * Výběr ze seznamu s hledáním (WAI-ARIA combobox, list autocomplete) — náhrada
 * <select> pro dlouhé seznamy subjektů, projektů, případů a úkolů. Hledá se
 * kdekoli v textu volby, bez ohledu na diakritiku a velikost písmen.
 *
 * Odesílá se jen skrytý input se stejným jménem a hodnotou jako dřívější
 * <select>, takže serverové akce ani GET filtry se nemění. Viditelné pole je
 * prázdné právě tehdy, když není nic vybráno — díky tomu funguje nativní
 * `required` (skryté inputy prohlížeč nevaliduje).
 */
export function SearchableSelect({
  name,
  options,
  value,
  defaultValue = "",
  onChange,
  emptyLabel,
  required = false,
  ariaLabel,
  className,
}: SearchableSelectProps) {
  // null = platí defaultValue (stav po načtení a po resetu formuláře).
  const [picked, setPicked] = useState<string | null>(null);
  // null = uživatel nepíše a pole ukazuje popisek vybrané volby.
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputId = useId();
  const listId = useId();

  // Hodnota mimo nabídku se chová jako u <select>: nic není vybráno.
  const selected = options.find(
    (option) => option.value === (value ?? picked ?? defaultValue),
  );
  const selectedValue = selected?.value ?? "";
  const searching = Boolean(query?.trim());

  const { rows, truncated } = useMemo(() => {
    const result = filterSelectOptions(options, query ?? "", MAX_ROWS);
    return {
      rows:
        searching || emptyLabel === undefined
          ? result.options
          : [{ value: "", label: emptyLabel }, ...result.options],
      truncated: result.truncated,
    };
  }, [options, query, searching, emptyLabel]);
  const active = Math.min(activeIndex, rows.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  // Po akci, která zůstává na stránce, React formulář resetuje. Skrytý ani
  // řízený input se tím nezmění, proto se výběr vrací k výchozí hodnotě tady.
  useEffect(() => {
    const form = wrapperRef.current?.closest("form");
    if (!form) {
      return;
    }
    const onReset = () => {
      setPicked(null);
      setQuery(null);
      setOpen(false);
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  // Text napsaný před hydratací React nevidí: pole by ukazovalo něco jiného,
  // než co je vybráno a co se odešle. S fokusem se z něj stane hledání, jinak
  // se pole vrátí k vybrané volbě.
  useEffect(() => {
    const input = wrapperRef.current?.querySelector<HTMLInputElement>(
      '[role="combobox"]',
    );
    if (!input || input.value === input.defaultValue) {
      return;
    }
    if (document.activeElement === input) {
      setQuery(input.value);
      setOpen(true);
    } else {
      input.value = input.defaultValue;
    }
  }, []);

  // Seznam je `fixed` podle polohy pole a jako popover leží v horní vrstvě
  // prohlížeče: neořízne ho dialog ani rolovací kontejner a neroztáhne stránku
  // do šířky. Bez podpory popoveru zůstává obyčejný `fixed` prvek.
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const list = listRef.current;
    if (!open || !wrapper || !list) {
      return;
    }
    const place = () => {
      const rect = wrapper.getBoundingClientRect();
      // Místo se měří ve viditelné části okna: na telefonu spodek zakrývá
      // klávesnice a seznam by pod ní nebyl vidět.
      const viewport = window.visualViewport;
      const visibleTop = viewport?.offsetTop ?? 0;
      const below =
        visibleTop + (viewport?.height ?? window.innerHeight) - rect.bottom;
      const above = rect.top - visibleTop;
      const upwards = below < 200 && above > below;
      const room = (upwards ? above : below) - 12;
      list.style.left = `${rect.left}px`;
      list.style.width = `${rect.width}px`;
      list.style.maxHeight = `${Math.max(96, Math.min(320, room))}px`;
      list.style.top = upwards ? "auto" : `${rect.bottom + 4}px`;
      list.style.bottom = upwards
        ? `${window.innerHeight - rect.top + 4}px`
        : "auto";
    };
    place();
    try {
      list.showPopover?.();
    } catch {
      // Už je zobrazený (dvojí spuštění efektu ve StrictMode).
    }
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    // Klávesnice telefonu mění jen visualViewport (okno se „nezmenší“).
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [open]);

  // Zvýrazněná volba musí být při pohybu šipkami vidět.
  useLayoutEffect(() => {
    const list = listRef.current;
    const item = open ? document.getElementById(`${listId}-${active}`) : null;
    if (!list || !item) {
      return;
    }
    if (item.offsetTop < list.scrollTop) {
      list.scrollTop = item.offsetTop;
    } else if (
      item.offsetTop + item.offsetHeight >
      list.scrollTop + list.clientHeight
    ) {
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
    }
  }, [open, active, listId]);

  function openList() {
    setOpen(true);
    // Bez hledání začíná zvýraznění na vybrané volbě.
    setActiveIndex(
      Math.max(
        0,
        rows.findIndex((option) => option.value === selectedValue),
      ),
    );
  }

  function close() {
    setOpen(false);
    setQuery(null);
  }

  function choose(next: string) {
    setPicked(next);
    close();
    if (next !== selectedValue) {
      onChange?.(next);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openList();
      } else if (rows.length > 0) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex((active + step + rows.length) % rows.length);
      }
    } else if (event.key === "Enter" && open) {
      // Enter při otevřeném seznamu vybírá, formulář se neodešle.
      event.preventDefault();
      if (rows[active]) {
        choose(rows[active].value);
      }
    } else if (event.key === "Escape" && open) {
      // Esc zavře jen seznam; okolní dialog reaguje až na další Esc.
      event.preventDefault();
      close();
    }
  }

  // Volby jedné skupiny (např. „Moje úkoly“) se vykreslí pod společným nadpisem.
  const sections: Array<{
    group?: string;
    items: Array<{ option: SelectOption; index: number }>;
  }> = [];
  rows.forEach((option, index) => {
    const last = sections[sections.length - 1];
    if (last && last.group === option.group) {
      last.items.push({ option, index });
    } else {
      sections.push({ group: option.group, items: [{ option, index }] });
    }
  });

  const renderOption = ({
    option,
    index,
  }: {
    option: SelectOption;
    index: number;
  }) => (
    <div
      key={option.value}
      id={optionId(index)}
      role="option"
      aria-selected={index === active}
      onMouseMove={() => {
        if (index !== active) {
          setActiveIndex(index);
        }
      }}
      onClick={() => choose(option.value)}
      className={cn(
        "cursor-pointer rounded px-3 py-2 break-words",
        index === active && "bg-[#17A2A2]/15",
        option.value === selectedValue && "font-semibold",
        option.value === "" && "text-[#566673]",
      )}
    >
      {option.label}
    </div>
  );

  return (
    <div ref={wrapperRef} className={cn("relative", className)}>
      <input type="hidden" name={name} value={selectedValue} />
      <TextInput
        id={inputId}
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={
          open && rows.length > 0 ? optionId(active) : undefined
        }
        autoComplete="off"
        spellCheck={false}
        required={required}
        placeholder={emptyLabel}
        value={query ?? selected?.label ?? ""}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          setActiveIndex(0);
        }}
        onClick={(event) => {
          if (!open) {
            openList();
          }
          if (query === null) {
            // Psaní má vybraný popisek nahradit, ne se k němu připojit.
            event.currentTarget.select();
          }
        }}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (query !== null && !searching && selectedValue !== "") {
            // Smazaný text = zrušený výběr (pole ukazuje, co se odešle).
            choose("");
          } else {
            close();
          }
        }}
        className="truncate pr-9"
      />
      <ChevronDown
        className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-[#566673]"
        aria-hidden="true"
      />
      {open ? (
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-labelledby={inputId}
          popover="manual"
          // Rolovací seznam je jinak zastávkou klávesy Tab (Chrome, Firefox):
          // fokus by skočil do seznamu, ten se při blur zavře a fokus zmizí.
          tabIndex={-1}
          // Klik do seznamu nesmí sebrat poli fokus (blur by seznam zavřel)…
          onMouseDown={(event) => event.preventDefault()}
          // …a nesmí aktivovat obalující <label>, který by ho hned znovu otevřel.
          onClick={(event) => event.preventDefault()}
          className="fixed right-auto z-50 m-0 overflow-y-auto rounded-md border border-[#dce4e8] bg-white p-1 text-sm font-normal text-[#0e1822] shadow-lg"
        >
          {sections.map((section) =>
            section.group ? (
              <div key={section.group} role="group" aria-label={section.group}>
                <div
                  aria-hidden="true"
                  className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-[#566673]"
                >
                  {section.group}
                </div>
                {section.items.map(renderOption)}
              </div>
            ) : (
              section.items.map(renderOption)
            ),
          )}
          {rows.length === 0 ? (
            <div role="presentation" className="px-3 py-2 text-[#566673]">
              Nic nenalezeno
            </div>
          ) : null}
          {truncated ? (
            <div
              role="presentation"
              className="px-3 py-2 text-xs text-[#566673]"
            >
              Zobrazeno prvních {MAX_ROWS}. Zpřesněte hledání…
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** SearchableSelect s viditelným popiskem (ten je zároveň jeho přístupným názvem). */
export function SearchableField({
  label,
  className,
  ...props
}: Omit<SearchableSelectProps, "ariaLabel" | "className"> & {
  label: string;
  /** Třídy obalujícího popisku (Field). */
  className?: string;
}) {
  return (
    <Field label={label} className={className}>
      <SearchableSelect ariaLabel={label} {...props} />
    </Field>
  );
}
