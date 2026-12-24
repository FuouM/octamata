// Cuts the performers out of their shots beside the player, so playback never waits for one (see cutouts.ts).
import { cutOut, printFaces, type Job } from './cutouts';

const canvas = (w:number,h:number) => new OffscreenCanvas(w,h);
const post = self.postMessage.bind(self) as (message:unknown,transfer:Transferable[])=>void;
self.onmessage = ({data}:MessageEvent<Job>) => {
  const images = data.kind==='piece'
    ? [cutOut(data.cells[0]!,data.key,data.scale,canvas)]
    : printFaces(data.cells,canvas).flat();
  for(const cell of data.cells)cell.image.close();
  const made = images.map(image=>(image as OffscreenCanvas).transferToImageBitmap());
  post(made,made);
};
