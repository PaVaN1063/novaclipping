// Leo stories directed by hand: the four first episodes with a BIG public reveal. Leo never says who he is:
// somebody (or something) else shows it, in front of the people who laughed at him, and their faces are the ending.
// lib/shots.ts puts each one on its script once (the script's lines are exactly the words of the shots).
export type AiShot = { title: string; placeName?: string; place: string; characters: string[]; action: string; camera: string; dialogue: { speaker: string; emotion: string; text: string }[] };
export type DirectedStory = { id: string; title: string; logline: string; shots: AiShot[] };

const say = (speaker: string, emotion: string, text: string) => ({ speaker, emotion, text });

const GRANDVIEW = { placeName: 'Grandview Residences', place: 'Outside a tall luxury glass apartment building at golden sunset, wide stone steps, big glass doors with warm light inside, small trees on both sides.' };
const AIRPORT = { placeName: 'Airport terminal', place: 'Airport terminal, daytime, bright fluorescent lights' };
const BAKERY = { placeName: 'Cozy bakery', place: 'Cozy bakery interior, morning sunlight' };
const BOUTIQUE = { placeName: 'Corner boutique', place: 'Corner boutique shop, morning, soft natural light' };

export const DIRECTED: DirectedStory[] = [
  {
    id: 'the-keys', title: 'The Keys',
    logline: 'Leo’s ex and her show-off boyfriend laugh at him outside a luxury building and call security. Then the whole staff runs out, lines up and bows — to Leo. He owns every floor.',
    shots: [
      { ...GRANDVIEW, title: 'Leo arrives', characters: ['Leo', 'Victoria Hale', 'Brad Sterling'], camera: 'Wide shot, slow push in',
        action: 'Leo walks up the steps in his plain black t-shirt with his hands in his pockets. Victoria and Brad stand arm in arm by the glass doors. Victoria looks him up and down and laughs.',
        dialogue: [say('Victoria Hale', 'mocking', 'Leo? Still wearing that same old t-shirt?')] },
      { ...GRANDVIEW, title: 'The keys', characters: ['Brad Sterling', 'Victoria Hale'], camera: 'Medium close-up on Brad, keys in front',
        action: 'Brad dangles a shiny set of apartment keys right in front of the camera with a cocky grin, his other arm around Victoria, who smiles proudly.',
        dialogue: [say('Brad Sterling', 'smug', 'We live here now. Fifth floor. You could never afford it.')] },
      { ...GRANDVIEW, title: 'Everybody laughs', characters: ['Brad Sterling', 'Leo'], camera: 'Close-up of Leo over Brad’s shoulder',
        action: 'Brad points at Leo and laughs loudly, and people passing by turn and laugh too. Leo is not hurt at all: he gives a small calm smile.',
        dialogue: [say('Brad Sterling', 'mocking', 'Security! Get this delivery boy out!'), say('Leo', 'calm', 'No need to shout.')] },
      { ...GRANDVIEW, title: 'The staff runs out', characters: ['Mr. Hayes', 'Leo'], camera: 'Wide shot from behind Leo, slow push in',
        action: 'The glass doors fly open. Mr. Hayes and a line of staff in uniform hurry out, straight past Brad, stand in two neat rows in front of Leo and all bow their heads at the same time.',
        dialogue: [say('Mr. Hayes', 'respectful', 'Welcome home, Mr. Leo!')] },
      { ...GRANDVIEW, title: 'He owns every floor', characters: ['Victoria Hale', 'Brad Sterling', 'Mr. Hayes'], camera: 'Close-up on Victoria and Brad’s shocked faces',
        action: 'Victoria’s mouth falls open and her hands go to her cheeks. Brad turns pale, and the keys slip out of his fingers and drop to the ground. The people behind them gasp.',
        dialogue: [say('Victoria Hale', 'shocked', 'Home?!'), say('Mr. Hayes', 'proud', 'He owns this building, ma’am. Every floor.')] },
      { ...GRANDVIEW, title: 'Enjoy the fifth floor', characters: ['Leo', 'Brad Sterling', 'Victoria Hale'], camera: 'Medium shot on Leo, then he walks away from the camera',
        action: 'Leo picks up the keys, puts them back in Brad’s shaking hand and smiles kindly. He walks between the bowing staff through the glass doors while Brad and Victoria stare, frozen.',
        dialogue: [say('Leo', 'calm', 'Enjoy the fifth floor.')] },
    ],
  },
  {
    id: '4a9d6250cbc2464a', title: 'They Laughed at Him. Then His Jet Arrived.',
    logline: 'At the airport, Emma and Brad treat Leo like a servant and the whole line laughs. Then a private jet rolls up to the window, and the crew marches in and bows to Leo.',
    shots: [
      { ...AIRPORT, title: 'Carry my bag', characters: ['Emma', 'Leo'], camera: 'Wide shot, slow push in',
        action: 'Leo stands quietly in line in his plain black t-shirt with a small old backpack. Emma struts in and drops her big pink suitcase right at his feet, snapping her fingers at him.',
        dialogue: [say('Emma', 'bossy', 'Hey, you! Carry my bag. Now.')] },
      { ...AIRPORT, title: 'Look at his shoes', characters: ['Brad Sterling', 'Emma', 'Leo'], camera: 'Medium shot on Brad and Emma',
        action: 'Brad points down at Leo’s simple shoes and laughs, holding his stomach. Emma giggles behind her hand and the people in the line start laughing too.',
        dialogue: [say('Brad Sterling', 'mocking', 'Look at those shoes! He came here by bus!')] },
      { ...AIRPORT, title: 'Leo stays kind', characters: ['Leo', 'Emma'], camera: 'Close-up on Leo, then Emma',
        action: 'Leo gently stands the suitcase up and rolls it back to Emma with a warm, calm smile. Emma rolls her eyes and flicks her hair.',
        dialogue: [say('Leo', 'kind', 'Here you go. Safe flight.'), say('Emma', 'smug', 'First class. You wouldn’t know.')] },
      { ...AIRPORT, title: 'The jet arrives', characters: ['Mr. Hayes', 'Leo'], camera: 'Wide shot from behind Leo toward the window',
        action: 'Behind the big window a shiny white private jet rolls to a stop. Mr. Hayes and two pilots in uniform march in, straight past Emma and Brad, stop in front of Leo and bow. The laughing stops.',
        dialogue: [say('Mr. Hayes', 'respectful', 'Mr. Leo! Your private jet is ready, sir.')] },
      { ...AIRPORT, title: 'His jet?!', characters: ['Emma', 'Brad Sterling', 'Mr. Hayes'], camera: 'Close-up on Emma and Brad’s shocked faces',
        action: 'Emma’s eyes go huge and her phone falls out of her hand. Brad’s smile dies and his mouth hangs open. Everyone in the line turns to stare at Leo.',
        dialogue: [say('Emma', 'shocked', 'His… private jet?!'), say('Mr. Hayes', 'proud', 'Ma’am, he owns the whole airline.')] },
      { ...AIRPORT, title: 'Next time, be kind', characters: ['Leo', 'Emma', 'Brad Sterling'], camera: 'Medium shot on Leo, then he walks away from the camera',
        action: 'Leo picks up Emma’s phone, hands it back with a kind smile and walks off between the two saluting pilots toward the jet. The whole line claps while Emma and Brad stand frozen and red in the face.',
        dialogue: [say('Leo', 'calm', 'The bus was full today.')] },
    ],
  },
  {
    id: 'bee31422ed9a4163', title: 'She Insulted the Barista… Then Saw the Magazine',
    logline: 'Victoria humiliates the barista in a small bakery while she waits to meet the famous owner. Then a little girl holds up a magazine — the barista’s face is on the cover.',
    shots: [
      { ...BAKERY, title: 'Victoria walks in', characters: ['Victoria Hale', 'Leo'], camera: 'Wide shot, slow push in',
        action: 'Victoria marches in wearing sunglasses and looks around with disgust. Leo, in a simple apron over his black t-shirt, smiles behind the counter and wipes a cup.',
        dialogue: [say('Victoria Hale', 'arrogant', 'Coffee. Quick. I’m meeting the owner today.')] },
      { ...BAKERY, title: 'She pushes it away', characters: ['Victoria Hale', 'Leo'], camera: 'Medium close-up on Victoria',
        action: 'Leo serves her a beautiful coffee. Victoria takes one look, pushes the cup away so it spills over the counter, and laughs at him. Other guests go quiet and stare.',
        dialogue: [say('Victoria Hale', 'mocking', 'Terrible! You’ll be wiping tables forever.')] },
      { ...BAKERY, title: 'Leo stays calm', characters: ['Leo', 'Victoria Hale'], camera: 'Close-up of Leo',
        action: 'Leo calmly wipes up the spilled coffee and puts a fresh cup in front of her with a small smile. Victoria crosses her arms.',
        dialogue: [say('Leo', 'calm', 'I’ll make you a new one.'), say('Victoria Hale', 'angry', 'I’ll tell the owner to fire you!')] },
      { ...BAKERY, title: 'The magazine', characters: ['Lily', 'Leo'], camera: 'Medium shot on Lily, slow push in on the magazine',
        action: 'Little Lily jumps up from her table holding a shiny business magazine. She turns it around: the big photo on the cover is Leo in an elegant suit. She points from the cover to Leo with huge eyes.',
        dialogue: [say('Lily', 'excited', 'It’s him! He’s the man on the cover!')] },
      { ...BAKERY, title: 'Meet the owner', characters: ['Victoria Hale', 'Grandma Rose'], camera: 'Close-up on Victoria’s shocked face',
        action: 'Victoria pulls off her sunglasses, looks at the magazine, then at Leo, and turns pale with her mouth wide open. Grandma Rose steps up beside her with a proud smile. All the guests gasp.',
        dialogue: [say('Victoria Hale', 'shocked', 'No… YOU are the owner?!'), say('Grandma Rose', 'proud', 'Of two hundred cafés, dear.')] },
      { ...BAKERY, title: 'On the house', characters: ['Leo', 'Victoria Hale', 'Lily'], camera: 'Medium shot on Leo',
        action: 'Leo gives Lily a cookie, then slides the fresh coffee to Victoria with a kind smile and goes back to wiping the tables. The guests clap. Victoria stands frozen, holding the cup with shaking hands.',
        dialogue: [say('Leo', 'calm', 'Coffee’s on the house. Meeting’s over.')] },
    ],
  },
  {
    id: '6269b9f5f6694ab0', title: '“You Can’t Afford This.” Then He Showed His Card.',
    logline: 'In a boutique, Leo picks the most expensive coat and Chloe and Victoria laugh him to the door. He puts down a black card — and the manager runs out: it is the owner’s card.',
    shots: [
      { ...BOUTIQUE, title: 'The expensive coat', characters: ['Leo', 'Chloe'], camera: 'Wide shot, slow push in',
        action: 'Leo, in his plain black t-shirt, gently touches a beautiful golden coat on a stand. Chloe, the salesgirl, rushes over and pulls it out of his hands.',
        dialogue: [say('Chloe', 'rude', 'Don’t touch that! You can’t afford it.')] },
      { ...BOUTIQUE, title: 'Victoria laughs', characters: ['Victoria Hale', 'Chloe'], camera: 'Medium close-up on Victoria',
        action: 'Victoria, loaded with shopping bags, looks at Leo’s clothes and bursts out laughing. Chloe laughs with her, and the other shoppers turn around and smirk.',
        dialogue: [say('Victoria Hale', 'mocking', 'He can’t even afford the hanger!')] },
      { ...BOUTIQUE, title: 'The door is there', characters: ['Chloe', 'Leo'], camera: 'Close-up of Leo over Chloe’s shoulder',
        action: 'Chloe points at the door with a cold face. Leo stays calm, reaches into his pocket and puts a plain black metal card on the counter.',
        dialogue: [say('Chloe', 'cold', 'The door is that way.'), say('Leo', 'calm', 'I’ll take the coat, please.')] },
      { ...BOUTIQUE, title: 'The black card', characters: ['Chloe', 'Mr. Hayes'], camera: 'Close-up on the card, then up to Chloe’s face',
        action: 'Chloe picks up the black card with a smirk, looks at it, and her smirk disappears. Her hands start to shake. Mr. Hayes hurries out from the back, sees the card and stops in shock.',
        dialogue: [say('Mr. Hayes', 'shocked', 'Chloe! That is the OWNER’S card!')] },
      { ...BOUTIQUE, title: 'He owns the store', characters: ['Victoria Hale', 'Chloe', 'Mr. Hayes'], camera: 'Close-up on Victoria and Chloe’s shocked faces',
        action: 'Mr. Hayes bows deeply toward Leo. Victoria’s shopping bags drop to the floor and her mouth falls open. Chloe covers her mouth with both hands. The other shoppers gasp.',
        dialogue: [say('Victoria Hale', 'shocked', 'He owns this store?!'), say('Mr. Hayes', 'proud', 'Mr. Leo owns the whole street, ma’am.')] },
      { ...BOUTIQUE, title: 'It was for her', characters: ['Leo', 'Grandma Rose', 'Chloe'], camera: 'Medium shot on Leo and Grandma Rose',
        action: 'Leo takes the golden coat and puts it gently around the shoulders of Grandma Rose, who was shivering by the door. She smiles with tears in her eyes. Chloe looks down, ashamed, while the shoppers clap.',
        dialogue: [say('Leo', 'kind', 'It was for her. She was cold.')] },
    ],
  },
];
