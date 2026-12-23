import { type ChosenPicture, PicturePicker } from "@myblog/ui/admin/PicturePicker";
import { useState } from "react";
import { createRoot } from "react-dom/client";

/** Opens the picker as a screen would and writes down what it handed back. Built only by a test. */
function Harness() {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ChosenPicture | null>(null);
  return (
    <>
      <button type="button" className="adm-btn" onClick={() => setOpen(true)}>
        Open picker
      </button>
      <output data-testid="picked">{picked ? JSON.stringify(picked) : ""}</output>
      <PicturePicker
        open={open}
        onClose={() => setOpen(false)}
        onPick={(picture) => {
          setPicked(picture);
          setOpen(false);
        }}
      />
    </>
  );
}

const place = document.createElement("div");
document.querySelector("main")?.append(place);
createRoot(place).render(<Harness />);
