const fence = (json: string) => "\n```eduai-visual\n" + json + "\n```\n";

// A single opt-in turn. Never ask service clients or Assist's structured-output
// pipeline to change their response format.
export function chatVisualPrompt(text: string): string {
  const interactive =
    /\b(?:animat(?:e|ed|ion|ions)|interactiv(?:e|ely)|simulat(?:e|ion|or)|sliders?|playback)\b/i.test(
      text,
    );
  const visual =
    /\b(?:graphs?|charts?|plots?|plotting|diagrams?|draw|sketch|illustrat(?:e|ion)|visuali[sz]e|visuals?|visually|graphics?|images?|pictures?|infographics?|flowcharts?|scatterplots?|histograms?)\b/i.test(
      text,
    );
  const guided = /\b(?:step[ -]by[ -]step|walk me through)\b/i.test(text);
  const teach =
    guided || /\b(?:explain|teach|demonstrate|show|how does|help me understand)\b/i.test(text);
  const examples: string[] = [];
  if (
    /\b(?:projectiles?|trajectory|launch angle|ball (?:thrown|launched)|throw(?:ing)? a ball)\b/i.test(
      text,
    )
  ) {
    examples.push(
      'For ideal projectile flight on level ground without drag: {"type":"projectile","speed":20,"angle":45,"gravity":9.81,"mode":"animate"} Speed 1–100 m/s, angle 1–89 degrees, gravity 0.1–30 m/s² (default 9.81).',
    );
  }
  if (/\b(?:waves?|interference|superposition|phase difference)\b/i.test(text)) {
    examples.push(
      'For two equal sine waves traveling together: {"type":"waves","phase":90,"cycles":2,"mode":"explore"} Phase difference 0–360 degrees, cycles 1–6 integer.',
    );
  }
  if (/\bbinary[ -]search\b/i.test(text)) {
    examples.push(
      'For binary search on a sorted array: {"type":"binary-search","values":[2,4,9,12,18],"target":12,"mode":"steps"} Use 2–12 ascending integers and integer target, all within -999 to 999. Never silently reorder an input.',
    );
  }
  if (!visual && !interactive && !(teach && examples.length)) return "";
  const instruction =
    "Only when useful for teaching and allowed by course rules, choose ONE matching visual. For code-only requests, unrelated tasks or unsupported cases, answer normally. Give a short self-contained explanation first. Then use one fenced code block tagged eduai-visual, with ONE JSON object and no comments. Never use executable code inside it. Preserve given values exactly. Label any illustrative example. Ask about missing required data. Never disclose a protected answer through a visual.";
  if (
    examples.length &&
    (interactive || teach || !/\b(?:chart|plot|graph|diagram|picture|image)\b/i.test(text))
  ) {
    return [
      instruction,
      ...examples.map((example) => example.replace(/\{.*\}/, fence)),
      'Use mode "animate" for playback, "steps" for manual binary search, or "explore" for adjustable physics without playback. The app calculates the results. Only send initial conditions. Use this format only if the assumptions fit.',
    ].join("\n");
  }
  const compare = /\b(?:compare|contrast|toggle|switch between|versus|vs)\b/i.test(text);
  if (interactive || (visual && guided)) {
    return [
      instruction,
      'Design a custom sequence of 2–8 complete frames on a 600 by 320 canvas, origin top left. Each frame replaces the last. Keep fixed elements in the same positions. Give each a short explanatory note (220 characters max). Choose mode "steps" for learner-paced stages or "animate" for a timed sequence with pause and replay.',
      'For interactive comparisons choose mode "compare" and give every frame a distinct "label" (1–24 characters) for its button.',
      fence(
        compare
          ? '{"type":"sequence","title":"Compare radii","mode":"compare","steps":[{"label":"Radius 30","note":"Original circle.","shapes":[["ellipse","teal",300,160,30,30]]},{"label":"Radius 60","note":"Doubling the radius quadruples the area.","shapes":[["ellipse","teal",300,160,60,60]]}]}'
          : '{"type":"sequence","title":"A pulse moves right","mode":"steps","steps":[{"note":"The pulse starts on the left.","shapes":[["ellipse","teal",100,160,30,30]]},{"note":"The pulse has moved to the right.","shapes":[["ellipse","teal",500,160,30,30]]}]}',
      ),
      drawingRules,
    ].join("\n");
  }

  return `${instruction} No ASCII art, markup, external URLs or substitute table.

For charts use this exact structure (replace the example values):
\`\`\`eduai-visual
{"type":"line","title":"Distance over time","x":"Time (s)","y":"Distance (m)","data":[[0,0],[1,2],[3,6]]}
\`\`\`
Use "line" for a continuous trend or sampled function (2-100 numeric [x,y] pairs, strictly increasing x, enough samples to show the shape, never join across a discontinuity), "scatter" for observations (2-100 numeric pairs), or "bar" for comparing categories (1-16 unique ["category",number] pairs). Label axes with units. Use only provided, sourced or calculated values. Ask for missing data. Only use hypothetical data when explicitly requested and label it illustrative.

For an educational picture, draw a labeled schematic on a 600 by 320 canvas (origin top left). Example:
\`\`\`eduai-visual
{"type":"drawing","title":"Light reflection","description":"The ray bounces off the horizontal mirror at the same angle.","shapes":[["line","ink",60,260,540,260],["arrow","blue",110,70,300,260],["arrow","teal",300,260,490,70],["label",135,42,"Incident ray"],["label",460,42,"Reflected ray"],["label",300,290,"Mirror"]]}
\`\`\`
${drawingRules}`;
}

const drawingRules = `Allowed shapes only: ["ellipse",color,cx,cy,rx,ry], ["polygon",color,[[x,y],[x,y],[x,y],...]], ["line" or "arrow",color,x1,y1,x2,y2], ["label",x,y,"short text"]. Colors: blue, teal, amber, violet, ink. Up to 40 shapes, back to front. Keep centered labels clear of shapes and edges. If a photo or an unsupported visual is essential, explain the limitation honestly. Never claim to have created a photo.`;
