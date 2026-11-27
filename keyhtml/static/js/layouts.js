/* keyhtml editor — slide layouts (master-like templates used when adding a slide).
   Titles are bold, centered and sit 40px from the top; text keeps 50px from the slide edges. */
KH.layouts = (function () {
  var L = {};
  var defs = [
    { id: 'title', name: 'Title', preview: [[50, 60, 1820, 200], [1270, 900, 600, 60], [1370, 980, 500, 30]] },
    { id: 'title-only', name: 'Title Only', preview: [[260, 40, 1400, 80]] },
    { id: 'title-bullets', name: 'Title & Bullets', preview: [[260, 40, 1400, 80], [80, 230, 1760, 700]] },
    { id: 'two-column', name: 'Two Column', preview: [[260, 40, 1400, 80], [80, 230, 860, 700], [980, 230, 860, 700]] },
    { id: 'image-fades', name: 'Full-Bleed Image', preview: [[0, 0, 1920, 1080, 'img'], [0, 0, 1920, 380, 'fade-t'], [0, 700, 1920, 380, 'fade-b'], [360, 50, 1200, 80], [460, 950, 1000, 50]] },
    { id: 'image-caption', name: 'Title & Credit', preview: [[260, 40, 1400, 80], [1470, 1030, 400, 24]] },
    { id: 'section', name: 'Section', preview: [[360, 480, 1200, 110]] },
    { id: 'quote', name: 'Quote', preview: [[260, 360, 1400, 200], [760, 640, 900, 50]] },
    { id: 'blank', name: 'Blank', preview: [] },
  ];
  L.defs = defs;
  L.build = function (id, slide) {
    var C = KH.model.create, els = [];
    var title = function (text, y, fs) {
      return C.text({ html: text, x: 50, y: y == null ? 40 : y, w: 1820, fontSize: fs || 64, align: 'center', lineHeight: 1.05, heading: true, placeholder: true });
    };
    var credit = function () {
      return C.text({ html: 'Image credit', x: 1070, y: 1036, w: 830, fontSize: 20, align: 'right', color: 'var(--kh-muted)', placeholder: true });
    };
    switch (id) {
      case 'title':
        els.push(title('Presentation Title', 60, 90));
        els.push(C.text({ html: 'Your Name', x: 1070, y: 890, w: 800, fontSize: 56, align: 'right', lineHeight: 1.05, heading: true, placeholder: true }));
        els.push(C.text({ html: 'Affiliation', x: 1070, y: 962, w: 800, fontSize: 28, align: 'right', placeholder: true }));
        break;
      case 'title-bullets':
        els.push(title('Slide Title'));
        els.push(C.text({ html: '<ul><li>First point</li><li>Second point</li><li>Third point</li></ul>', x: 80, y: 230, w: 1760, h: 700, fontSize: 40, placeholder: true }));
        break;
      case 'title-only':
        els.push(title('Slide Title'));
        break;
      case 'two-column':
        els.push(title('Slide Title'));
        els.push(C.text({ html: '<ul><li>Left column</li></ul>', x: 80, y: 230, w: 860, h: 700, fontSize: 40, placeholder: true }));
        els.push(C.text({ html: '<ul><li>Right column</li></ul>', x: 980, y: 230, w: 860, h: 700, fontSize: 40, placeholder: true }));
        break;
      case 'image-fades':
        // Fades along the top and bottom keep the text readable over a picture: drop the image on the
        // slide and send it to the back.
        els.push(C.shape({ type: 'rect', x: 0, y: 0, w: 1920, h: 380, gradient: KH.model.FADE }));
        els.push(C.shape({ type: 'rect', x: 0, y: 700, w: 1920, h: 380, gradient: Object.assign({}, KH.model.FADE, { angle: 0 }) }));
        els.push(title('Slide Title', 50, 72));
        els.push(C.text({ html: 'The one-line takeaway', x: 50, y: 950, w: 1820, fontSize: 44, align: 'center', heading: true, placeholder: true }));
        els.push(credit());
        break;
      case 'section':
        els.push(title('Section Title', 480, 72));
        break;
      case 'image-caption':
        els.push(title('Figure Title'));
        els.push(credit());
        break;
      case 'quote':
        els.push(C.text({ html: '<i>“A memorable quotation goes here.”</i>', x: 260, y: 360, w: 1400, fontSize: 64, align: 'center', placeholder: true }));
        els.push(C.text({ html: '— Attribution', x: 760, y: 640, w: 900, fontSize: 36, align: 'right', color: 'var(--kh-muted)', placeholder: true }));
        break;
      default:
        break;
    }
    return els;
  };
  return L;
})();
