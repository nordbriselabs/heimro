/**
 * German UI texts, the source of truth for the translation keys (ADR-0005).
 * `as const` keeps the literal strings, so `tsc` also checks the `{{variables}}` of each call.
 */
export const de = {
  // The property overview on the Home tab (spec "Screens and navigation", F1).
  // Without a property, the overview shows the onboarding's form instead (`onboarding`).
  propertyOverview: {
    // Opens "Zuhause bearbeiten" (`propertyEdit`) for the property shown.
    editProperty: 'Zuhause bearbeiten',
    noFloorsTitle: 'Noch keine Geschosse',
    noFloors:
      'Räume werden nach Geschossen geordnet. Zuerst ein Geschoss anlegen, zum Beispiel „Erdgeschoss“, dann darin die Räume.',
    createFloor: 'Geschoss anlegen',
    // Below the floors: sorting and renaming them (`floorEdit`).
    editFloors: 'Geschosse bearbeiten',
    noRooms: 'In diesem Geschoss gibt es noch keine Räume.',
    // The button under each floor's rooms; screen readers hear `createRoomOn`, naming the floor.
    createRoom: '+ Raum',
    createRoomOn: 'Raum anlegen in {{floor}}',
    // Always above the tab bar: opens the camera; the wall is chosen after the shot.
    takePhoto: 'Foto aufnehmen',
  },
  // Creating a room on a floor (screen "Edit floor/room", F1 point 3; "Core flows" →
  // Onboarding, step 3). A suggestion is stored as the room's name.
  roomCreate: {
    title: 'Raum anlegen',
    intro:
      'Neuer Raum in {{floor}}. Einen Vorschlag antippen, um den Raum gleich anzulegen, oder einen eigenen Namen eingeben.',
    suggestionsLabel: 'Vorschläge',
    suggestionHint: 'Legt den Raum mit diesem Namen an.',
    suggestion: {
      kitchen: 'Küche',
      bathroom: 'Bad',
      livingRoom: 'Wohnzimmer',
      bedroom: 'Schlafzimmer',
      childrensRoom: 'Kinderzimmer',
      hallway: 'Flur',
      guestToilet: 'Gäste-WC',
      study: 'Arbeitszimmer',
      diningRoom: 'Esszimmer',
      utilityRoom: 'Hauswirtschaftsraum',
      storageRoom: 'Abstellraum',
    },
    nameLabel: 'Eigener Name',
    save: 'Raum anlegen',
  },
  // Renaming a room, reached from the room detail (screen "Edit floor/room", F1 point 3).
  roomRename: {
    title: 'Raum umbenennen',
    intro: 'Einen neuen Namen für den Raum eingeben.',
    nameLabel: 'Name',
    save: 'Speichern',
  },
  // The texts next to a room's name field (`roomCreate`, `roomRename`): why the name was refused,
  // or that it was not saved.
  roomName: {
    issue: {
      required: 'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Küche“.',
      tooLong:
        'Der Name ist {{actual}} Zeichen lang, erlaubt sind höchstens {{max}}. Den Namen kürzen.',
      invalidCharacters:
        'Der Name enthält unsichtbare Steuerzeichen, die Heimro nicht speichern kann, zum Beispiel aus einem kopierten Text. Den Namen neu eintippen.',
      invalid: 'Heimro kann diesen Namen nicht speichern. Den Namen ändern und erneut versuchen.',
    },
    // After "Neu laden"; saving is open again. `save` is the label of the form's save button.
    // `notSaved` for a rename: another name is stored than the input. The save may have landed and
    // the input changed since, so never that nothing is saved (#753). `notCreated` for a new Room:
    // it is not stored at all.
    notSaved:
      'Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind. Erneut „{{save}}“ tippen.',
    notCreated:
      'Nicht gespeichert. Heimro hat nachgesehen: Der Raum ist noch nicht angelegt. Erneut „{{save}}“ tippen.',
    // After "Neu laden" of a new room, floor or wall: the unconfirmed try landed as `stored`, and
    // another name is typed by now (#760). `saveCreated` is the button then: it renames the entry
    // instead of creating a second one.
    createdAs:
      'Heimro hat nachgesehen: Der vorige Versuch hat geklappt, angelegt ist „{{stored}}“. „{{save}}“ tippen, um stattdessen den eingegebenen Namen zu speichern.',
    saveCreated: 'Umbenennen',
  },
  // The room detail (screen "Room detail", F1 point 4): its walls, each opens its detail, and below
  // its documents and devices.
  roomDetail: {
    wallsTitle: 'Wände',
    noWalls: 'In diesem Raum gibt es noch keine Wände. Mit „Wand anlegen“ die erste anlegen.',
    createWall: 'Wand anlegen',
    // Per wall the number of its photos (trash left out) and the newest as a preview (#141).
    // `count` picks the plural form, `number` is the count formatted with `format.number`.
    wallPhotoCount_one: '{{number}} Foto',
    wallPhotoCount_other: '{{number}} Fotos',
    noWallPhotos: 'Noch keine Fotos',
    // In place of the preview when its file is missing or cannot be read; nothing is lost.
    previewUnavailable: 'Vorschau nicht verfügbar',
    // Read by screen readers for the whole row: the wall's name and its number of photos.
    wallLabel_one: '{{wall}}, {{number}} Foto',
    wallLabel_other: '{{wall}}, {{number}} Fotos',
    wallLabelNoPhotos: '{{wall}}, noch keine Fotos',
    // The documents and devices in the room (#479). A long section shows its first entries, and a
    // button for all of them; `number` is their count formatted with `format.number`.
    documentsTitle: 'Dokumente',
    noDocuments:
      'In diesem Raum gibt es noch keine Dokumente. Mit „+ Dokument“ das erste hinzufügen.',
    allDocuments: 'Alle {{number}} Dokumente anzeigen',
    fewerDocuments: 'Weniger Dokumente anzeigen',
    devicesTitle: 'Geräte',
    noDevices: 'In diesem Raum gibt es noch keine Geräte. Mit „+ Gerät“ das erste anlegen.',
    allDevices: 'Alle {{number}} Geräte anzeigen',
    fewerDevices: 'Weniger Geräte anzeigen',
  },
  // Creating a wall in a room with a free name (F1 point 4), reached from the room detail. A
  // suggestion is stored as the wall's name; the suggestions are the ones the room does not have
  // yet, and without one left, `intro` stands alone.
  wallCreate: {
    title: 'Wand anlegen',
    intro: 'Neue Wand in {{room}}. Einen Namen eingeben, zum Beispiel „Wand mit Tür“.',
    introWithSuggestions:
      'Neue Wand in {{room}}. Einen Vorschlag antippen, um die Wand gleich anzulegen, oder einen eigenen Namen eingeben, zum Beispiel „Wand mit Tür“.',
    suggestionHint: 'Legt die Wand mit diesem Namen an.',
    suggestion: {
      north: 'Nordwand',
      east: 'Ostwand',
      south: 'Südwand',
      west: 'Westwand',
    },
    nameLabel: 'Name',
    save: 'Wand anlegen',
  },
  // The text next to a wall's name field when the name is missing (`wallCreate`); every other
  // issue of a name reads as the room's (`roomName.issue`).
  wallName: {
    issue: {
      required: 'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Nordwand“.',
    },
  },
  // The photos of the wall detail (F2, #187), grouped by stage; a tap opens the full view. The
  // date comes formatted (`format.date`); the note is shown as it is, never through t().
  wallDetail: {
    photosTitle: 'Fotos',
    noPhotos: 'An dieser Wand gibt es noch keine Fotos.',
    // Opens the camera (#295) or the system's photo picker (#294) for a new photo of this wall.
    takePhoto: 'Foto aufnehmen',
    fromGallery: 'Foto aus der Galerie',
    // Read by screen readers for a stage's heading: the stage and its number of photos. `count`
    // picks the plural form, `number` is the count formatted with `format.number`.
    stageLabel_one: '{{stage}}, {{number}} Foto',
    stageLabel_other: '{{stage}}, {{number}} Fotos',
    takenAt: 'Aufgenommen am {{date}}',
    // Read by screen readers for a photo's whole row; `note` only where the photo has one.
    photoLabel: 'Foto vom {{date}}, {{stage}}',
    photoLabelWithNote: 'Foto vom {{date}}, {{stage}}, Notiz: {{note}}',
    photoHint: 'Öffnet das Foto in der Vollansicht.',
    // In place of the preview when its file is missing or cannot be read; nothing is lost.
    previewUnavailable: 'Vorschau nicht verfügbar',
    retry: 'Erneut versuchen',
    // A photo's "Bearbeiten" (#190); a screen reader names the photo by its date and stage.
    edit: 'Bearbeiten',
    editLabel: 'Foto vom {{date}}, {{stage}}, bearbeiten',
    // A photo's "Foto löschen" (#176), behind the shared delete dialog; read as "Bearbeiten".
    delete: 'Foto löschen',
    deleteLabel: 'Foto vom {{date}}, {{stage}}, löschen',
    // A photo has no name; the dialog's title names it by its date, as in the full view.
    deleteName: 'Foto vom {{date}}',
    // A photo's "Markierungen" (#219): opens the photo editor; read as "Bearbeiten".
    markings: 'Markierungen',
    markingsLabel: 'Markierungen auf Foto vom {{date}}, {{stage}}, ansehen',
    // Opens the before/after overlay (#252); shown only with at least two photos.
    overlay: 'Überlagerung',
  },
  // The before/after overlay of a wall (spec F7, #252): choosing base and overlay photo.
  overlay: {
    title: 'Überlagerung',
    intro:
      'Zwei Fotos dieser Wand wählen: das Basisfoto, meist die fertige Wand, und das Überlagerungsfoto, das darübergelegt wird, meist der Rohbau.',
    baseTitle: 'Basisfoto',
    overlayTitle: 'Überlagerungsfoto',
    // A photo to choose; a screen reader names it by its date and stage.
    optionLabel: 'Foto vom {{date}}, {{stage}}',
    // Read for the photo that is already the other one of the pair, which cannot be chosen:
    // `option` is the photo's `optionLabel`, `reason` one of the two texts below.
    optionTakenLabel: '{{option}}, {{reason}}',
    usedAsBase: 'Schon als Basisfoto gewählt',
    usedAsOverlay: 'Schon als Überlagerungsfoto gewählt',
    swap: 'Fotos tauschen',
    tooFewPhotosTitle: 'Zu wenige Fotos',
    tooFewPhotos:
      'Für die Überlagerung braucht diese Wand mindestens zwei Fotos. Ein weiteres Foto dieser Wand aufnehmen und die Überlagerung dann erneut öffnen.',
    // Shown until the user closes it, then never again on this device (#258).
    photoTip: {
      title: 'Tipp für Rohbaufotos',
      text: 'Rohbaufotos möglichst frontal und immer vom selben Standort aufnehmen. Dann passen sie in der Überlagerung besser zum Foto der fertigen Wand.',
      close: 'Verstanden',
    },
    alignmentTitle: 'Ausrichtung',
    alignmentStored: 'Für diese beiden Fotos ist eine Ausrichtung gespeichert und geladen.',
    alignmentNone: 'Diese beiden Fotos sind noch nicht aufeinander ausgerichtet.',
    // ADR-0043 §6: a broken stored alignment is never used; setting it again replaces it.
    alignmentInvalid:
      'Heimro kann die gespeicherte Ausrichtung dieser beiden Fotos nicht lesen und verwendet sie deshalb nicht. Die Fotos sind unverändert. Die beiden Fotos neu ausrichten.',
    // ADR-0043 §1: aligning again is refused while a photo has no valid size, so no such advice.
    alignmentInvalidPhotoSize:
      'Heimro kann die gespeicherte Ausrichtung nicht verwenden, weil zu einem der beiden Fotos keine gültige Größe gespeichert ist. Die Fotos liegen deshalb ohne Ausrichtung übereinander. Ein anderes Foto wählen.',
    // Instead of the texts above while no alignment can be set at all (ADR-0043 §1).
    alignmentImpossible:
      'Diese beiden Fotos lassen sich nicht ausrichten, weil zu einem davon keine gültige Größe gespeichert ist. Ein anderes Foto wählen.',
    alignStart: 'Fotos ausrichten',
    alignAgain: 'Neu ausrichten',
    // A calm hint for values beyond the thresholds of ADR-0043 §5 (#256). It blocks nothing, and no
    // text ever calls an alignment right or safe (LEITLINIE). The title is read before the reasons.
    warning: {
      title: 'Die Ausrichtung könnte ungenau sein',
      reason: {
        error: 'An den gesetzten Punkten weichen die beiden Fotos deutlich voneinander ab.',
        scale: 'Das Überlagerungsfoto ist stark vergrößert oder verkleinert.',
        rotation: 'Das Überlagerungsfoto ist stark gedreht.',
      },
      advice:
        'Im Vergleich nachsehen, ob beide Fotos dieselbe Stelle zeigen. Bei Bedarf feinjustieren oder neu ausrichten.',
    },
    // Setting two control points on both photos (#254). A failed save uses `dataAccess.error`.
    align: {
      title: 'Fotos ausrichten',
      close: 'Schließen',
      // The choice of the photo to show; `number` is how many points it has.
      photo: {
        base: 'Basisfoto: {{number}} von 2 Punkten',
        overlay: 'Überlagerungsfoto: {{number}} von 2 Punkten',
      },
      imageHint:
        'Auf das Foto tippen, um einen Punkt zu setzen. Einen Punkt mit einem Finger ziehen, um ihn zu verschieben. Mit zwei Fingern oder doppeltem Tippen vergrößern.',
      hint: {
        first:
          'Punkt 1: Auf eine Stelle tippen, die auf beiden Fotos zu sehen ist, zum Beispiel eine Fensterecke.',
        second:
          'Punkt 2: Auf eine zweite Stelle tippen, die auf beiden Fotos zu sehen ist, möglichst weit von Punkt 1 entfernt.',
        other:
          'Dieselben zwei Stellen in derselben Reihenfolge auch auf dem anderen Foto antippen. Dafür oben das andere Foto wählen.',
        done: 'Alle Punkte sind gesetzt. Einen Punkt zum Verschieben mit dem Finger ziehen, dann die Ausrichtung speichern.',
      },
      replaces:
        'Die gespeicherten Punkte sind geladen. Speichern ersetzt die bisherige Ausrichtung dieser beiden Fotos.',
      // A retry found a stored alignment after the user had set points, which are kept.
      replacesKept:
        'Für diese beiden Fotos ist schon eine Ausrichtung gespeichert. Die neu gesetzten Punkte bleiben, und Speichern ersetzt die bisherige Ausrichtung. Um sie zu behalten, ohne Speichern schließen.',
      replacesInvalid:
        'Die gespeicherte Ausrichtung dieser beiden Fotos ist beschädigt und lässt sich nicht laden. Die Punkte neu setzen. Speichern ersetzt sie.',
      // Whether there is one is not known, as the read failed.
      replacesUnread:
        'Heimro konnte nicht lesen, ob für diese beiden Fotos schon eine Ausrichtung gespeichert ist. Gibt es eine, ist sie unverändert. Speichern ersetzt sie.',
      clear: 'Punkte dieses Fotos entfernen',
      save: 'Ausrichtung speichern',
      notSaved:
        'Die Ausrichtung ist nicht gespeichert, eine frühere ist unverändert. Erneut speichern.',
      issue: {
        missing: {
          base: 'Auf dem Basisfoto fehlen Punkte. Zwei Punkte setzen und dann speichern.',
          overlay:
            'Auf dem Überlagerungsfoto fehlen Punkte. Zwei Punkte setzen und dann speichern.',
        },
        tooClose: {
          base: 'Die beiden Punkte auf dem Basisfoto liegen zu nah beieinander. Einen davon weiter weg ziehen und erneut speichern.',
          overlay:
            'Die beiden Punkte auf dem Überlagerungsfoto liegen zu nah beieinander. Einen davon weiter weg ziehen und erneut speichern.',
        },
        'transform-out-of-range':
          'Aus diesen Punkten lässt sich keine brauchbare Ausrichtung berechnen. Die Punkte auf beiden Fotos weiter auseinander setzen und erneut speichern.',
        'invalid-photo-size':
          'Heimro kann diese beiden Fotos nicht ausrichten, weil zu einem davon keine gültige Größe gespeichert ist. Es wurde nichts geändert. Schließen und ein anderes Foto wählen.',
        'different-walls':
          'Heimro kann diese beiden Fotos nicht ausrichten, denn sie gehören nicht mehr zur selben Wand. Es wurde nichts geändert. Schließen und die Fotos neu wählen.',
        other:
          'Heimro kann die Ausrichtung mit diesen Punkten nicht speichern. Die Punkte neu setzen und erneut speichern.',
      },
      notFoundTitle: 'Fotos nicht gefunden',
      notFound:
        'Eines der beiden Fotos gibt es an dieser Wand nicht mehr, zum Beispiel weil es gelöscht wurde. Schließen und die Fotos neu wählen.',
      impossibleTitle: 'Ausrichten nicht möglich',
      fileUnreadable:
        'Die Bilddatei dieses Fotos fehlt auf dem Gerät oder lässt sich nicht lesen. Heimro hat nichts verändert. Schließen und ein anderes Foto wählen.',
    },
    // Adjusting the stored alignment by hand (#255). A failed save uses `dataAccess.error`.
    fineTune: {
      title: 'Feinjustieren',
      // The button on the overlay screen, shown only for a stored alignment.
      open: 'Von Hand feinjustieren',
      cancel: 'Abbrechen',
      save: 'Speichern',
      reset: 'Zurücksetzen',
      hint: 'Das Überlagerungsfoto mit einem Finger verschieben, mit zwei Fingern vergrößern, verkleinern und drehen.',
      stepsTitle: 'In kleinen Schritten',
      step: {
        left: 'Nach links',
        right: 'Nach rechts',
        up: 'Nach oben',
        down: 'Nach unten',
        smaller: 'Kleiner',
        larger: 'Größer',
        turnLeft: 'Nach links drehen',
        turnRight: 'Nach rechts drehen',
      },
      notSaved:
        'Die Änderung ist nicht gespeichert, die bisherige Ausrichtung ist unverändert. Erneut „Speichern“ tippen.',
      issue: {
        'invalid-photo-size':
          'Heimro kann die Änderung nicht speichern, weil zu einem der beiden Fotos keine gültige Größe gespeichert ist. Die bisherige Ausrichtung ist unverändert. Abbrechen und ein anderes Foto wählen.',
        // Only an alignment from a changed backup has such points (ADR-0043 §3).
        'points-too-close':
          'Heimro kann die Änderung nicht speichern, weil die gespeicherten Punkte dieser Ausrichtung zu nah beieinander liegen. Die bisherige Ausrichtung ist unverändert. Abbrechen und die Fotos neu ausrichten.',
        other:
          'Heimro kann das Überlagerungsfoto an dieser Stelle nicht speichern. Die bisherige Ausrichtung ist unverändert. Zurücksetzen, neu justieren und erneut speichern.',
      },
      impossibleTitle: 'Feinjustieren nicht möglich',
      impossible: {
        none: 'Diese beiden Fotos sind noch nicht aufeinander ausgerichtet. Schließen und zuerst die Fotos ausrichten.',
        invalid:
          'Heimro kann die gespeicherte Ausrichtung dieser beiden Fotos nicht lesen. Die Fotos sind unverändert. Schließen und die Fotos neu ausrichten.',
      },
      fileUnreadable:
        'Die Bilddatei dieses Fotos fehlt auf dem Gerät oder lässt sich nicht lesen. Heimro hat nichts verändert. Abbrechen und ein anderes Foto wählen.',
    },
    // Copying the markings of the overlay photo to the base photo (#257). `count` picks the plural
    // form, `number` is the count formatted with `format.number`.
    transfer: {
      title: 'Markierungen',
      intro:
        'Die Markierungen des Überlagerungsfotos mit ihren Maßen auf das Basisfoto kopieren. Ihre Lage dort folgt der gespeicherten Ausrichtung.',
      needsAlignment:
        'Zum Übertragen braucht Heimro eine gespeicherte Ausrichtung dieser beiden Fotos, die es verwenden kann.',
      start: 'Markierungen übertragen',
      confirmTitle: 'Markierungen übertragen?',
      confirm:
        'Heimro kopiert alle Markierungen des Überlagerungsfotos auf das Basisfoto. Ihre Maße stehen dort mit „ca.“. Vorhandene Markierungen auf beiden Fotos bleiben unverändert. Zurücknehmen lässt sich das nur einzeln, indem die Kopien auf dem Basisfoto gelöscht werden.',
      confirmAction: 'Übertragen',
      cancel: 'Abbrechen',
      done_one:
        '{{number}} Markierung übertragen. Unter „Markierungen“ des Basisfotos prüfen, ob die Lage passt.',
      done_other:
        '{{number}} Markierungen übertragen. Unter „Markierungen“ des Basisfotos prüfen, ob die Lage passt.',
      noneNew: 'Es wurde keine Markierung neu übertragen.',
      empty:
        'Auf dem Überlagerungsfoto ist nichts eingezeichnet. Es wurde nichts übertragen. Zuerst dort Leitungen einzeichnen oder die Fotos tauschen.',
      // Why markings were left out; each line stands below `done` or `noneNew`.
      left: {
        already_one:
          '{{number}} Markierung war schon auf dem Basisfoto und wurde nicht noch einmal übertragen.',
        already_other:
          '{{number}} Markierungen waren schon auf dem Basisfoto und wurden nicht noch einmal übertragen.',
        outside_one:
          '{{number}} Markierung läge außerhalb des Basisfotos und wurde nicht übertragen. Auf dem Überlagerungsfoto ist sie unverändert.',
        outside_other:
          '{{number}} Markierungen lägen außerhalb des Basisfotos und wurden nicht übertragen. Auf dem Überlagerungsfoto sind sie unverändert.',
        invalid_one:
          '{{number}} Markierung ist beschädigt und wurde nicht übertragen. Heimro hat sie nicht verändert.',
        invalid_other:
          '{{number}} Markierungen sind beschädigt und wurden nicht übertragen. Heimro hat sie nicht verändert.',
      },
      // What "Neu laden" found after an uncertain transfer.
      landed:
        'Die Markierungen sind doch übertragen. Unter „Markierungen“ des Basisfotos prüfen, ob die Lage passt.',
      notTransferred:
        'Die Markierungen sind nicht übertragen, auf beiden Fotos ist alles unverändert. Erneut „Markierungen übertragen“ tippen.',
      refused: {
        'different-walls':
          'Heimro kann die Markierungen nicht übertragen, denn die beiden Fotos gehören nicht mehr zur selben Wand. Es wurde nichts geändert. Zur Wand zurückgehen und die Überlagerung erneut öffnen.',
        'invalid-photo-size':
          'Heimro kann die Markierungen nicht übertragen, weil zu einem der beiden Fotos keine gültige Größe gespeichert ist. Es wurde nichts geändert. Ein anderes Foto wählen.',
      },
      // Replace the texts of `dataAccess.error` that speak of saving one entry.
      failure: {
        title: 'Nicht übertragen',
        uncertainTitle: 'Übertragung nicht bestätigt',
        uncertain:
          'Beim Abschließen der Übertragung hat das Gerät einen Fehler gemeldet. Die Markierungen sind vielleicht trotzdem übertragen. Neu laden, dann prüft Heimro, ob sie auf dem Basisfoto sind.',
        writesBlocked:
          'Gerade stellt Heimro Daten aus einem Backup wieder her oder schreibt die Daten für den Support. Solange das läuft, ändert Heimro keine Daten. Es wurde nichts übertragen. Warten, bis der Vorgang abgeschlossen ist, dann erneut versuchen.',
        changed:
          'Die beiden Fotos, ihre Ausrichtung oder ihre Wand haben sich inzwischen geändert. Es wurde nichts übertragen. Neu laden, um den aktuellen Stand zu sehen.',
      },
    },
    // The comparison (#253): both photos on each other, faded or split by a divider.
    compareTitle: 'Vergleich',
    mode: { opacity: 'Deckkraft', swipe: 'Wischvergleich' },
    // Read for the two photos; `base` and `overlay` are their `optionLabel`.
    imageLabel: 'Basisfoto: {{base}}. Darüber das Überlagerungsfoto: {{overlay}}.',
    opacityLabel: 'Deckkraft des Überlagerungsfotos',
    opacityValue: 'Deckkraft des Überlagerungsfotos: {{percent}} %',
    dividerLabel: 'Trennlinie: links das Überlagerungsfoto, rechts das Basisfoto',
    swipeHint:
      'Links das Überlagerungsfoto, rechts das Basisfoto. Die Trennlinie mit dem Finger nach links oder rechts ziehen.',
    // The value a screen reader reads for the opacity and the divider.
    percent: '{{percent}} %',
    fileUnreadableTitle: {
      base: 'Basisfoto kann nicht angezeigt werden',
      overlay: 'Überlagerungsfoto kann nicht angezeigt werden',
    },
    fileUnreadable:
      'Die Bilddatei dieses Fotos fehlt auf dem Gerät oder lässt sich nicht lesen. Heimro hat nichts verändert. Erneut versuchen oder unten ein anderes Foto wählen.',
    retry: 'Erneut versuchen',
  },
  // Changing a photo's note and stage from the wall detail (#190). The date stays as it is.
  photoEdit: {
    title: 'Foto bearbeiten',
    intro: 'Notiz und Stufe ändern. Ein leeres Notizfeld entfernt die Notiz.',
    noteLabel: 'Notiz (freiwillig)',
    stageLabel: 'Stufe',
    save: 'Speichern',
    cancel: 'Abbrechen',
    // After "Neu laden" found other values stored than the input; saving is open again. The save may
    // have landed and the input changed since, so never that nothing is saved (#753).
    notSaved:
      'Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind. Erneut „Speichern“ tippen.',
    noteIssue: {
      tooLong:
        'Die Notiz ist {{actual}} Zeichen lang, erlaubt sind höchstens {{max}}. Die Notiz kürzen.',
      invalidCharacters:
        'Die Notiz enthält unsichtbare Steuerzeichen, die Heimro nicht speichern kann, zum Beispiel aus einem kopierten Text. Die Notiz neu eintippen.',
      invalid: 'Heimro kann diese Notiz nicht speichern. Die Notiz ändern und erneut versuchen.',
    },
    stageIssue: 'Heimro kann das Foto ohne Stufe nicht speichern. Eine Stufe wählen.',
  },
  // The camera for a new photo (#295, ADR-0027 §1): the permission, the preview and the shutter.
  photoCamera: {
    checking: 'Kamera wird geöffnet …',
    starting: 'Kamera startet …',
    shooting: 'Foto wird aufgenommen …',
    // Right after the app start: the shutter is locked until the start cleanup has ended (#542).
    waitingForCleanup:
      'Heimro räumt nach dem Start noch Zwischendateien auf. Auslösen ist gleich möglich …',
    // Read by screen readers for the live picture of the camera.
    preview: 'Kamerabild',
    shutter: 'Auslösen',
    cancel: 'Abbrechen',
    // The user left the app or the page during the shot.
    interrupted: 'Die letzte Aufnahme wurde unterbrochen. Bitte erneut auslösen.',
    deniedTitle: 'Kamera nicht erlaubt',
    // Android's page of the app can also delete its data, so the text warns of that.
    denied:
      'Heimro darf die Kamera nicht benutzen und kann deshalb kein Foto aufnehmen. In den Einstellungen von Heimro die Kamera erlauben (auf manchen Geräten unter „Berechtigungen“) und dann hierher zurückkehren. Oder ein Foto aus der Galerie nehmen, dafür ist keine Erlaubnis nötig. In den Einstellungen die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    openSettings: 'Zu den Einstellungen',
    fromGallery: 'Foto aus der Galerie',
    settingsFailed: {
      title: 'Einstellungen nicht geöffnet',
      message:
        'Heimro konnte die Einstellungen nicht öffnen. Die Einstellungen des Geräts selbst öffnen, dort nach „Heimro“ suchen und die Kamera erlauben. Die Daten von Heimro dabei nicht löschen, sonst gehen alle Daten verloren.',
      close: 'Schließen',
    },
    lowStorageTitle: 'Wenig Speicher frei',
    lowStorage:
      'Auf dem Gerät sind weniger als {{megabytes}} MB frei. Heimro kann ein neues Foto dann nicht speichern. Vor der Aufnahme andere Fotos in der Galerie oder nicht mehr benötigte Apps löschen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    // iOS has no link to its storage settings, so the text names the place.
    lowStorageNoSettings:
      'Auf dem Gerät sind weniger als {{megabytes}} MB frei. Heimro kann ein neues Foto dann nicht speichern. Vor der Aufnahme unter Einstellungen → Allgemein → iPhone-Speicher nachsehen und andere Fotos oder nicht mehr benötigte Apps löschen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    // The same two for the photo of a document (#476).
    lowStorageDocument:
      'Auf dem Gerät sind weniger als {{megabytes}} MB frei. Heimro kann ein neues Dokument dann nicht speichern. Vor der Aufnahme andere Fotos in der Galerie oder nicht mehr benötigte Apps löschen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    lowStorageDocumentNoSettings:
      'Auf dem Gerät sind weniger als {{megabytes}} MB frei. Heimro kann ein neues Dokument dann nicht speichern. Vor der Aufnahme unter Einstellungen → Allgemein → iPhone-Speicher nachsehen und andere Fotos oder nicht mehr benötigte Apps löschen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    manageStorage: 'Speicher verwalten',
  },
  // A new photo from the picker (#294) or the camera (#295) until it is processed (ADR-0027 §5,
  // ADR-0037): the progress and one text per kind of failure. Nothing of it is saved then.
  photoCapture: {
    // From the tap until the picker hands the photo over; the picker covers it while it is open.
    picking: 'Warten auf das Foto …',
    processing: 'Foto wird aufbereitet …',
    cancel: 'Abbrechen',
    notLoadedTitle: 'Foto nicht geladen',
    notLoaded:
      'Heimro konnte das gewählte Foto nicht laden. Vielleicht liegt es nur in einem Online-Speicher, zum Beispiel iCloud oder Google Drive, und das Gerät ist gerade offline. Das Gerät mit dem Internet verbinden oder das Foto zuerst auf dem Gerät speichern, dann erneut versuchen. Eine so gespeicherte Kopie bleibt außerhalb von Heimro liegen. Sobald das Foto in Heimro gespeichert ist, lässt sie sich löschen. Oder ein anderes Foto wählen.',
    notTakenTitle: 'Foto nicht aufgenommen',
    notTaken:
      'Die Kamera hat kein Foto geliefert, deshalb ist nichts gespeichert. Das Foto erneut aufnehmen. Klappt es wieder nicht, andere Apps mit Kamera schließen und prüfen, ob auf dem Gerät noch Speicher frei ist.',
    // The camera failed before the photo of the last shot came.
    shotLost:
      'Die Kamera ist ausgefallen, und die letzte Aufnahme wurde nicht übernommen. Vielleicht benutzt gerade eine andere App die Kamera. Andere Apps mit Kamera schließen und das Foto erneut aufnehmen. Oder ein Foto aus der Galerie nehmen.',
    cameraUnavailableTitle: 'Kamera startet nicht',
    cameraUnavailable:
      'Das Gerät konnte die Kamera nicht starten. Vielleicht benutzt sie gerade eine andere App. Andere Apps mit Kamera schließen und erneut versuchen. Oder ein Foto aus der Galerie nehmen.',
    notOpenedTitle: 'Foto kann nicht geöffnet werden',
    unsupportedFormat:
      'Das Foto ist im HEIC-Format gespeichert (Fotoformat von iPhones), das dieses Gerät nicht öffnen kann. Die Wand mit der Kamera aufnehmen oder ein anderes Foto wählen. Oder sich dieses Foto als JPEG schicken lassen, zum Beispiel über „Teilen“ auf dem iPhone, und dann das JPEG wählen. Für künftige Fotos auf dem iPhone unter Einstellungen → Kamera → Formate „Maximale Kompatibilität“ einstellen.',
    decodeFailed:
      'Heimro konnte das gewählte Foto nicht öffnen. Vielleicht ist die Datei beschädigt oder hat ein Format, das dieses Gerät nicht kennt. Ein anderes Foto wählen oder die Wand mit der Kamera aufnehmen.',
    // The same two for the photo of a document (#476).
    unsupportedFormatDocument:
      'Das Foto ist im HEIC-Format gespeichert (Fotoformat von iPhones), das dieses Gerät nicht öffnen kann. Das Dokument mit der Kamera aufnehmen oder ein anderes Foto wählen. Oder sich dieses Foto als JPEG schicken lassen, zum Beispiel über „Teilen“ auf dem iPhone, und dann das JPEG wählen. Für künftige Fotos auf dem iPhone unter Einstellungen → Kamera → Formate „Maximale Kompatibilität“ einstellen.',
    decodeFailedDocument:
      'Heimro konnte das gewählte Foto nicht öffnen. Vielleicht ist die Datei beschädigt oder hat ein Format, das dieses Gerät nicht kennt. Ein anderes Foto wählen oder das Dokument mit der Kamera aufnehmen.',
    decodeFailedCamera:
      'Heimro konnte das aufgenommene Foto nicht öffnen, wahrscheinlich ist die Datei beschädigt. Es ist nicht gespeichert. Das Foto erneut aufnehmen.',
    notProcessedTitle: 'Foto nicht aufbereitet',
    cacheIo:
      'Das Gerät konnte beim Aufbereiten eine Zwischendatei nicht speichern oder lesen. Meist ist der Speicher voll. Andere Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    // iOS has no link to its storage settings, so the text names the place.
    cacheIoNoSettings:
      'Das Gerät konnte beim Aufbereiten eine Zwischendatei nicht speichern oder lesen. Meist ist der Speicher voll. Unter Einstellungen → Allgemein → iPhone-Speicher nachsehen, andere Fotos oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    // After a failure of a camera photo the shot itself is deleted, so these texts say to take it
    // again. The one exception is `photoKept` below.
    cacheIoCamera:
      'Das Gerät konnte beim Aufbereiten eine Zwischendatei nicht speichern oder lesen. Das Foto ist nicht gespeichert. Meist ist der Speicher voll. Andere Fotos in der Galerie oder nicht mehr benötigte Apps löschen und das Foto erneut aufnehmen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    cacheIoCameraNoSettings:
      'Das Gerät konnte beim Aufbereiten eine Zwischendatei nicht speichern oder lesen. Das Foto ist nicht gespeichert. Meist ist der Speicher voll. Unter Einstellungen → Allgemein → iPhone-Speicher nachsehen, andere Fotos oder nicht mehr benötigte Apps löschen und das Foto erneut aufnehmen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    // Only for a camera shot that could not be moved and is still in the cache (#542): "Erneut
    // versuchen" processes that same file. Every other way on deletes it.
    photoKeptTitle: 'Foto noch nicht gespeichert',
    photoKept:
      'Heimro konnte das aufgenommene Foto nicht aufbereiten. Es ist noch nicht gespeichert, Heimro behält es aber vorerst. Meist ist der Speicher voll. Speicher freigeben, zum Beispiel andere Fotos in der Galerie oder nicht mehr benötigte Apps löschen, und dann „Erneut versuchen“ wählen. Wird Heimro vorher beendet, ist das Foto verloren. „Erneut aufnehmen“ verwirft es und öffnet die Kamera. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    // iOS has no link to its storage settings, so the text names the place.
    photoKeptNoSettings:
      'Heimro konnte das aufgenommene Foto nicht aufbereiten. Es ist noch nicht gespeichert, Heimro behält es aber vorerst. Meist ist der Speicher voll. Speicher freigeben: unter Einstellungen → Allgemein → iPhone-Speicher nachsehen und andere Fotos oder nicht mehr benötigte Apps löschen. Dann „Erneut versuchen“ wählen. Wird Heimro vorher beendet, ist das Foto verloren. „Erneut aufnehmen“ verwirft es und öffnet die Kamera. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    appError:
      'Heimro konnte das Foto nicht sicher aufbereiten und hat es deshalb nicht gespeichert. Das ist ein Fehler der App, nicht des Fotos. Erneut versuchen. Klappt es wieder nicht, das Problem melden.',
    appErrorCamera:
      'Heimro konnte das Foto nicht sicher aufbereiten und hat es deshalb nicht gespeichert. Das ist ein Fehler der App, nicht des Fotos. Das Foto erneut aufnehmen. Klappt es wieder nicht, das Problem melden.',
    appErrorRepeated:
      'Heimro konnte das Foto wieder nicht sicher aufbereiten und hat es deshalb nicht gespeichert. Das ist ein Fehler der App, nicht des Fotos. Bitte das Problem melden: Der E-Mail-Entwurf enthält nur die Art des Fehlers, den Schritt und die Versionen von Heimro und Betriebssystem, nicht das Foto.',
    action: {
      retry: 'Erneut versuchen',
      chooseAnother: 'Anderes Foto wählen',
      takeAgain: 'Erneut aufnehmen',
      useCamera: 'Mit der Kamera aufnehmen',
      useGallery: 'Foto aus der Galerie',
      manageStorage: 'Speicher verwalten',
      report: 'Problem melden',
    },
  },
  // The page with the camera from the overview (#297), until the photo is saved.
  newPhoto: { title: 'Neues Foto' },
  // The save step of a new photo (#294, #296): the wall it goes to, its stage, date and note. The
  // names are the user's; they go in as values, never as keys. The date comes formatted.
  photoSaveStep: {
    title: 'Foto speichern',
    // Only for a photo picked before Android ended the app. Read by screen readers for the photo.
    preview: 'Das ausgewählte Foto',
    previewFailed:
      'Heimro kann das Foto hier nicht anzeigen. Es ist trotzdem da und lässt sich speichern.',
    wall: 'Wand: {{name}}',
    room: 'Raum: {{room}}, {{floor}}',
    changeWall: 'Andere Wand wählen',
    wallLabel: 'Wand',
    wallGone:
      'Die Wand „{{name}}“ gibt es nicht mehr, oder sie liegt im Papierkorb. Eine andere Wand wählen. Oder unter „Mehr“ im Papierkorb nachsehen und sie dort wiederherstellen. Das Foto bleibt so lange hier.',
    wallMissing: 'Die Wand für das Foto fehlt. Oben einen Raum und eine Wand wählen.',
    roomLabel: 'Raum',
    noRoomChosen: 'Noch kein Raum gewählt',
    // The buttons of `toTrash`, `createRoom` and "Geschoss anlegen" open a screen above the step.
    noHome:
      'In Heimro gibt es gerade kein Zuhause. Liegt es im Papierkorb, es dort wiederherstellen und mit „Home“ hierher zurückkehren. Das Foto bleibt so lange hier. Sonst abbrechen, unter „Home“ ein Zuhause anlegen und das Foto erneut hinzufügen.',
    toTrash: 'Zum Papierkorb',
    noFloor:
      'Noch kein Geschoss angelegt. Zuerst ein Geschoss anlegen, dann einen Raum. Das Foto bleibt so lange hier.',
    noRoom: 'Noch kein Raum angelegt. Zuerst einen Raum anlegen. Das Foto bleibt so lange hier.',
    createRoom: 'Raum anlegen in {{floor}}',
    noWalls: 'In diesem Raum gibt es noch keine Wand. Einen Vorschlag antippen legt sie an.',
    newWall: 'Neue Wand',
    newWallHint: 'Legt die Wand mit diesem Namen an und wählt sie für das Foto.',
    otherWall: 'Wand mit eigenem Namen anlegen',
    stageLabel: 'Stufe',
    takenAt: 'Aufgenommen am {{date}}',
    editHint: 'Stufe und Notiz lassen sich nach dem Speichern über „Bearbeiten“ ändern.',
    // While a save whose outcome is open may have stored the photo with this input.
    inputFixed:
      'Wand, Stufe und Notiz lassen sich gerade nicht ändern, weil das Foto vielleicht schon damit gespeichert ist. Stufe und Notiz lassen sich nach dem Speichern über „Bearbeiten“ ändern.',
    // In place of "Foto verwerfen?" where Heimro finds that an unconfirmed save worked.
    storedTitle: 'Foto ist gespeichert',
    stored:
      'Das Speichern hat doch geklappt. Das Foto liegt an der gewählten Wand. Soll es nicht bleiben, es dort löschen.',
    storedOk: 'OK',
    save: 'Speichern',
    saving: 'Foto wird gespeichert …',
    cancel: 'Abbrechen',
    // In place of "Abbrechen" where the photo cannot be saved any more.
    close: 'Schließen',
  },
  // Asked before a photo that is not saved is dropped (ADR-0035). It promises no deletion.
  photoDiscard: {
    title: 'Foto verwerfen?',
    unsaved:
      'Das Foto ist noch nicht in Heimro gespeichert. Nach dem Verwerfen muss es erneut hinzugefügt werden.',
    // Asked while the save runs. The save can end while the question is open, and the text stays, so
    // it must be true whichever way the save ends.
    saving:
      'Das Speichern hat schon begonnen. Vielleicht bleibt das Foto trotz „Verwerfen“ gespeichert. Danach zuerst bei den Fotos der gewählten Wand nachsehen. Nur wenn es dort fehlt, es erneut hinzufügen.',
    maybeSaved:
      'Das Foto ist vielleicht schon gespeichert. Nach dem Verwerfen zuerst bei den Fotos der gewählten Wand nachsehen. Nur wenn es dort fehlt, es erneut hinzufügen.',
    keep: 'Behalten',
    discard: 'Verwerfen',
  },
  // Adding a document with a photo (#476) or a PDF (#477): the page with the ways to it, and the parts
  // of its form that "Dokument bearbeiten" does not have.
  newDocument: {
    title: 'Dokument hinzufügen',
    intro:
      'Eine Rechnung, ein Angebot, einen Vertrag oder eine Anleitung fotografieren, ein Foto davon wählen oder eine PDF-Datei übernehmen. Danach folgen die Angaben zum Dokument.',
    takePhoto: 'Foto aufnehmen',
    fromGallery: 'Foto aus der Galerie',
    pickPdf: 'PDF auswählen',
    pdfHint:
      'Eine PDF-Datei darf bis {{megabytes}} MB groß sein. Liegt sie in einer Mail, sie dort zuerst auf dem Gerät speichern. Diese Kopie bleibt außerhalb von Heimro liegen. Sobald das Dokument in Heimro gespeichert ist, lässt sie sich löschen.',
    // From the tap until the file is loaded and checked; the file dialog covers it while it is open.
    pickingPdf: 'PDF wird geladen und geprüft …',
    // In place of the photo above the form. It never names the file.
    pdf: 'PDF-Datei ausgewählt, Größe aufgerundet {{megabytes}} MB. Heimro speichert sie unverändert.',
    notInGallery: 'Was hier aufgenommen wird, bleibt in Heimro und erscheint nicht in der Galerie.',
    // Read by screen readers for the photo above the form.
    preview: 'Foto des Dokuments',
    previewFailed:
      'Heimro kann das Foto hier nicht anzeigen. Es ist trotzdem da und wird mit dem Dokument gespeichert.',
    saving: 'Dokument wird gespeichert …',
    // While a save whose outcome is open may have stored the document with these details.
    detailsFixed:
      'Die Angaben lassen sich gerade nicht ändern, weil das Dokument vielleicht schon damit gespeichert ist. Nach dem Speichern geht das über „Bearbeiten“.',
    // Like `documentForm.refused`, while an earlier try may have stored the document.
    refusedUnconfirmed: 'Vor dem neuen Versuch diese Angaben prüfen: {{fields}}.',
    cancel: 'Abbrechen',
    // In place of "Abbrechen" where the document cannot be saved any more.
    close: 'Schließen',
  },
  // Asked before a document that is not saved is dropped (#476): the texts of `photoDiscard` for a
  // photo or a PDF with its details.
  documentDiscard: {
    title: 'Dokument verwerfen?',
    unsaved:
      'Das Dokument ist noch nicht in Heimro gespeichert. Nach dem Verwerfen muss es mit allen Angaben erneut hinzugefügt werden.',
    // True whichever way the running save ends, as in `photoDiscard`.
    saving:
      'Das Speichern hat schon begonnen. Vielleicht bleibt das Dokument trotz „Verwerfen“ gespeichert. Danach zuerst unter „Dokumente“ nachsehen. Nur wenn es dort fehlt, es erneut hinzufügen.',
    maybeSaved:
      'Das Dokument ist vielleicht schon gespeichert. Nach dem Verwerfen zuerst unter „Dokumente“ nachsehen. Nur wenn es dort fehlt, es erneut hinzufügen.',
    keep: 'Behalten',
    discard: 'Verwerfen',
  },
  // The same for a photo taken in Heimro (#648): it is in no gallery, so it is gone afterwards.
  documentShotDiscard: {
    title: 'Dokument verwerfen?',
    unsaved:
      'Das Dokument ist noch nicht in Heimro gespeichert. Das Foto gibt es nur hier: Nach dem Verwerfen ist es weg. Das Dokument muss dann neu fotografiert und mit allen Angaben erneut hinzugefügt werden.',
    saving:
      'Das Speichern hat schon begonnen. Vielleicht bleibt das Dokument trotz „Verwerfen“ gespeichert. Danach zuerst unter „Dokumente“ nachsehen. Fehlt es dort, ist auch das Foto weg. Nur dann das Dokument neu fotografieren und erneut hinzufügen.',
    maybeSaved:
      'Das Dokument ist vielleicht schon gespeichert. Nach dem Verwerfen zuerst unter „Dokumente“ nachsehen. Fehlt es dort, ist auch das Foto weg. Nur dann das Dokument neu fotografieren und erneut hinzufügen.',
    keep: 'Behalten',
    discard: 'Verwerfen',
  },
  // A new photo that could not be saved (#293, ADR-0035); one text per kind in
  // `stored-file-save.ts`, and the same keys as `documentSave` below. The
  // photo exists only in memory until then, so each text without a retry says to add it again,
  // which fits the gallery and the camera. The texts under `unconfirmed` stand in while an attempt
  // may have saved it all the same (ADR-0058): they never say that it is not saved, and ask to look
  // for it before adding it again.
  photoSave: {
    notSavedTitle: 'Foto nicht gespeichert',
    maybeSavedTitle: 'Speichern nicht bestätigt',
    restoreRunning:
      'Gerade läuft eine Wiederherstellung. Das Foto wurde nicht gespeichert. Es danach erneut hinzufügen.',
    sourceGone: 'Die gewählte Bilddatei ist auf dem Gerät nicht mehr da. Das Foto erneut wählen.',
    contentMismatch:
      'Beim Kontrollieren war die gespeicherte Bilddatei nicht dieselbe wie die gewählte. Heimro hat sie deshalb nicht übernommen. Das Foto erneut wählen.',
    lowStorage:
      'Auf dem Gerät sind weniger als {{megabytes}} MB frei. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro dabei nicht schließen, sonst geht dieses Foto verloren. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    storageUnavailable:
      'Heimro kann gerade nicht auf den Ordner für die Fotos zugreifen. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann abbrechen, Heimro ganz schließen und wieder öffnen. Das Foto dann erneut hinzufügen.',
    fileNotWritten:
      'Das Gerät konnte die Bilddatei nicht vollständig speichern. Erneut versuchen. Klappt es wieder nicht, prüfen, ob auf dem Gerät genug Speicher frei ist.',
    writesBlocked:
      'Gerade stellt Heimro Daten aus einem Backup wieder her oder schreibt die Daten für den Support. Solange das läuft, speichert Heimro nichts. Warten, bis der Vorgang abgeschlossen ist, dann erneut versuchen.',
    targetMissing:
      'Die Wand für das Foto gibt es nicht mehr, oder sie liegt im Papierkorb. Oben eine andere Wand wählen und speichern. Oder unter „Mehr“ im Papierkorb nachsehen. Liegt sie dort, einzeln oder mit ihrem Raum oder Geschoss, sie wiederherstellen und erneut versuchen. Das Foto bleibt so lange hier.',
    storageFull:
      'Auf dem Gerät ist kein Speicher mehr frei. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro dabei nicht schließen, sonst geht dieses Foto verloren. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    rowNotCreated:
      'Beim Speichern hat das Gerät einen Fehler gemeldet. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann abbrechen, Heimro ganz schließen und wieder öffnen. Das Foto dann erneut hinzufügen.',
    maybeSaved:
      'Beim Abschließen des Speicherns hat das Gerät einen Fehler gemeldet. Das Foto ist vielleicht trotzdem gespeichert. Erneut versuchen: Heimro prüft dabei zuerst, ob das Foto schon gespeichert ist.',
    restartRequired:
      'Ein Speichervorgang konnte nicht sauber abgebrochen werden. Bisher Gespeichertes bleibt erhalten, dieses Foto geht beim Neustart verloren. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und das Foto erneut hinzufügen.',
    dataReplaced:
      'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Das Foto gehörte zum Stand davor und wurde nicht gespeichert. Es erneut hinzufügen.',
    unconfirmed: {
      sourceGone:
        'Das Foto ist vielleicht schon gespeichert. Für einen neuen Versuch fehlt aber die gewählte Bilddatei. Zuerst bei den Fotos der Wand nachsehen. Nur wenn das Foto dort fehlt, es erneut wählen.',
      contentMismatch:
        'Das Foto ist vielleicht schon gespeichert. Beim neuen Versuch war die gespeicherte Bilddatei aber nicht dieselbe wie die gewählte. Zuerst bei den Fotos der Wand nachsehen. Nur wenn das Foto dort fehlt, es erneut wählen.',
      lowStorage:
        'Das Foto ist vielleicht schon gespeichert, Heimro konnte es aber nicht bestätigen. Für einen neuen Versuch sind auf dem Gerät weniger als {{megabytes}} MB frei. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro dabei nicht schließen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
      storageUnavailable:
        'Das Foto ist vielleicht schon gespeichert. Heimro kann das gerade nicht prüfen, weil es nicht auf den Ordner für die Fotos zugreifen kann. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann abbrechen, Heimro ganz schließen und wieder öffnen. Dann zuerst bei den Fotos der Wand nachsehen. Nur wenn das Foto dort fehlt, es erneut hinzufügen.',
      fileNotWritten:
        'Das Foto ist vielleicht schon gespeichert, Heimro konnte es aber nicht bestätigen. Beim neuen Versuch konnte das Gerät die Bilddatei nicht vollständig speichern. Erneut versuchen. Klappt es wieder nicht, abbrechen und zuerst bei den Fotos der Wand nachsehen. Nur wenn das Foto dort fehlt, es erneut hinzufügen.',
      writesBlocked:
        'Das Foto ist vielleicht schon gespeichert. Heimro kann das gerade nicht prüfen, weil es Daten aus einem Backup wiederherstellt oder die Daten für den Support schreibt. Warten, bis der Vorgang abgeschlossen ist, dann erneut versuchen.',
      targetMissing:
        'Das Foto ist vielleicht schon gespeichert. Die Wand gibt es aber nicht mehr, oder sie liegt im Papierkorb. Unter „Mehr“ im Papierkorb nachsehen. Liegt sie dort, einzeln oder mit ihrem Raum oder Geschoss, sie wiederherstellen und erneut versuchen: Heimro prüft dabei zuerst, ob das Foto schon gespeichert ist. Sonst abbrechen und das Foto an einer anderen Wand erneut hinzufügen.',
      storageFull:
        'Das Foto ist vielleicht schon gespeichert. Heimro konnte das nicht prüfen, weil auf dem Gerät kein Speicher mehr frei ist. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro dabei nicht schließen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
      rowNotCreated:
        'Das Foto ist vielleicht schon gespeichert. Beim neuen Versuch hat das Gerät einen Fehler gemeldet. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann abbrechen, Heimro ganz schließen und wieder öffnen. Dann zuerst bei den Fotos der Wand nachsehen. Nur wenn das Foto dort fehlt, es erneut hinzufügen.',
      restartRequired:
        'Ein Speichervorgang konnte nicht sauber abgebrochen werden. Das Foto ist vielleicht trotzdem gespeichert. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und zuerst bei den Fotos der Wand nachsehen. Nur wenn das Foto dort fehlt, es erneut hinzufügen.',
      dataReplaced:
        'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Das Foto ist vielleicht trotzdem gespeichert. Zuerst bei den Fotos der Wand nachsehen. Nur wenn das Foto dort fehlt, es erneut hinzufügen.',
    },
    action: {
      retry: 'Erneut versuchen',
      manageStorage: 'Speicher verwalten',
      pickAgain: 'Foto erneut wählen',
    },
  },
  // A new document that could not be saved (#476, ADR-0060 §1): the texts of `photoSave` for a
  // document, whose photo and details exist only in memory until then. The texts under `unconfirmed`
  // never ask to change the details: they are locked while the next try starts from an ID whose row
  // may exist. Once that ID is given up because its file changed, they can be changed again,
  // although these texts still show.
  documentSave: {
    notSavedTitle: 'Dokument nicht gespeichert',
    maybeSavedTitle: 'Speichern nicht bestätigt',
    restoreRunning:
      'Gerade läuft eine Wiederherstellung. Das Dokument wurde nicht gespeichert. Es danach erneut hinzufügen.',
    // Only for a PDF: the system may delete the copy the file dialog made (ADR-0060 §3).
    sourceGone:
      'Heimro kann die gewählte Datei nicht mehr lesen. Das Gerät hat die Kopie, mit der Heimro arbeitet, inzwischen gelöscht oder verändert, zum Beispiel weil wenig Speicher frei ist. Die Datei erneut wählen.',
    contentMismatch:
      'Beim Kontrollieren war die gespeicherte Datei nicht dieselbe wie die gewählte. Heimro hat sie deshalb nicht übernommen. Die Datei erneut wählen.',
    lowStorage:
      'Auf dem Gerät sind weniger als {{megabytes}} MB frei. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro dabei nicht schließen, sonst geht dieses Dokument verloren. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    storageUnavailable:
      'Heimro kann gerade nicht auf den Ordner für die Dokumente zugreifen. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann abbrechen, Heimro ganz schließen und wieder öffnen. Das Dokument dann erneut hinzufügen.',
    fileNotWritten:
      'Das Gerät konnte die Datei nicht vollständig speichern. Erneut versuchen. Klappt es wieder nicht, prüfen, ob auf dem Gerät genug Speicher frei ist.',
    writesBlocked:
      'Gerade stellt Heimro Daten aus einem Backup wieder her oder schreibt die Daten für den Support. Solange das läuft, speichert Heimro nichts. Warten, bis der Vorgang abgeschlossen ist, dann erneut versuchen.',
    targetMissing:
      'Der gewählte Kontakt, der Raum, das Gerät oder das Zuhause ist nicht mehr da oder liegt im Papierkorb, oder Raum und Gerät gehören nicht zusammen. Die Auswahl ändern oder entfernen und erneut versuchen. Oder unter „Mehr“ im Papierkorb nachsehen, den Eintrag wiederherstellen und erneut versuchen.',
    storageFull:
      'Auf dem Gerät ist kein Speicher mehr frei. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro dabei nicht schließen, sonst geht dieses Dokument verloren. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    rowNotCreated:
      'Beim Speichern hat das Gerät einen Fehler gemeldet. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann abbrechen, Heimro ganz schließen und wieder öffnen. Das Dokument dann erneut hinzufügen.',
    maybeSaved:
      'Beim Abschließen des Speicherns hat das Gerät einen Fehler gemeldet. Das Dokument ist vielleicht trotzdem gespeichert. Erneut versuchen: Heimro prüft dabei zuerst, ob das Dokument schon gespeichert ist.',
    restartRequired:
      'Ein Speichervorgang konnte nicht sauber abgebrochen werden. Bisher Gespeichertes bleibt erhalten, dieses Dokument geht beim Neustart verloren. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und das Dokument erneut hinzufügen.',
    dataReplaced:
      'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Das Dokument gehörte zum Stand davor und wurde nicht gespeichert. Es erneut hinzufügen.',
    unconfirmed: {
      sourceGone:
        'Das Dokument ist vielleicht schon gespeichert. Für einen neuen Versuch kann Heimro die gewählte Datei nicht mehr lesen. Zuerst unter „Dokumente“ nachsehen. Nur wenn das Dokument dort fehlt, die Datei erneut wählen.',
      contentMismatch:
        'Das Dokument ist vielleicht schon gespeichert. Beim neuen Versuch war die gespeicherte Datei aber nicht dieselbe wie die gewählte. Zuerst unter „Dokumente“ nachsehen. Nur wenn das Dokument dort fehlt, die Datei erneut wählen.',
      lowStorage:
        'Das Dokument ist vielleicht schon gespeichert, Heimro konnte es aber nicht bestätigen. Für einen neuen Versuch sind auf dem Gerät weniger als {{megabytes}} MB frei. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro dabei nicht schließen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
      storageUnavailable:
        'Das Dokument ist vielleicht schon gespeichert. Heimro kann das gerade nicht prüfen, weil es nicht auf den Ordner für die Dokumente zugreifen kann. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann abbrechen, Heimro ganz schließen und wieder öffnen. Dann zuerst unter „Dokumente“ nachsehen. Nur wenn das Dokument dort fehlt, es erneut hinzufügen.',
      fileNotWritten:
        'Das Dokument ist vielleicht schon gespeichert, Heimro konnte es aber nicht bestätigen. Beim neuen Versuch konnte das Gerät die Datei nicht vollständig speichern. Erneut versuchen. Klappt es wieder nicht, abbrechen und zuerst unter „Dokumente“ nachsehen. Nur wenn das Dokument dort fehlt, es erneut hinzufügen.',
      writesBlocked:
        'Das Dokument ist vielleicht schon gespeichert. Heimro kann das gerade nicht prüfen, weil es Daten aus einem Backup wiederherstellt oder die Daten für den Support schreibt. Warten, bis der Vorgang abgeschlossen ist, dann erneut versuchen.',
      targetMissing:
        'Das Dokument ist vielleicht schon gespeichert. Der gewählte Kontakt, der Raum, das Gerät oder das Zuhause ist aber nicht mehr da oder liegt im Papierkorb, oder Raum und Gerät gehören nicht zusammen. Unter „Mehr“ im Papierkorb nachsehen. Liegt der Eintrag dort, ihn wiederherstellen und erneut versuchen: Heimro prüft dabei zuerst, ob das Dokument schon gespeichert ist. Sonst abbrechen und zuerst unter „Dokumente“ nachsehen. Nur wenn das Dokument dort fehlt, es erneut hinzufügen.',
      storageFull:
        'Das Dokument ist vielleicht schon gespeichert. Heimro konnte das nicht prüfen, weil auf dem Gerät kein Speicher mehr frei ist. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro dabei nicht schließen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
      rowNotCreated:
        'Das Dokument ist vielleicht schon gespeichert. Beim neuen Versuch hat das Gerät einen Fehler gemeldet. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann abbrechen, Heimro ganz schließen und wieder öffnen. Dann zuerst unter „Dokumente“ nachsehen. Nur wenn das Dokument dort fehlt, es erneut hinzufügen.',
      restartRequired:
        'Ein Speichervorgang konnte nicht sauber abgebrochen werden. Das Dokument ist vielleicht trotzdem gespeichert. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und zuerst unter „Dokumente“ nachsehen. Nur wenn das Dokument dort fehlt, es erneut hinzufügen.',
      dataReplaced:
        'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Das Dokument ist vielleicht trotzdem gespeichert. Zuerst unter „Dokumente“ nachsehen. Nur wenn das Dokument dort fehlt, es erneut hinzufügen.',
    },
    action: {
      retry: 'Erneut versuchen',
      manageStorage: 'Speicher verwalten',
      pickAgain: 'Datei erneut wählen',
    },
  },
  // A PDF for a new document that could not be fetched with the system's file dialog, or that Heimro
  // does not take in (#477, ADR-0060 §2). It also shows in the form, below a save that failed, so no
  // text says whether the document is saved.
  pdfPick: {
    notLoadedTitle: 'Datei nicht geladen',
    noPicker:
      'Heimro konnte die Dateiauswahl nicht öffnen, weil auf diesem Gerät keine App dafür aktiv ist. In den Einstellungen des Geräts nachsehen, ob die App „Dateien“ deaktiviert ist, und sie aktivieren. Dann die Datei erneut wählen.',
    busy: 'Die Dateiauswahl ist noch offen oder schließt sich gerade. Einen Moment warten, dann die Datei erneut wählen.',
    unreadable:
      'Heimro konnte die gewählte Datei nicht laden. Vielleicht liegt sie nur in einem Online-Speicher, zum Beispiel iCloud oder Google Drive, und das Gerät ist gerade offline. Das Gerät mit dem Internet verbinden oder die Datei zuerst auf dem Gerät speichern, dann erneut wählen. Eine so gespeicherte Kopie bleibt außerhalb von Heimro liegen. Sobald das Dokument in Heimro gespeichert ist, lässt sie sich löschen.',
    storageFull:
      'Auf dem Gerät ist zu wenig Speicher frei, um die gewählte Datei zu laden. Fotos in der Galerie oder nicht mehr benötigte Apps löschen, dann die Datei erneut wählen. Heimro selbst und die Daten von Heimro nicht löschen, sonst gehen alle Daten verloren.',
    failed:
      'Beim Laden der Datei ist ein unerwarteter Fehler aufgetreten. Die Datei erneut wählen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
    refusedTitle: 'Datei nicht übernommen',
    notAPdf:
      'Die gewählte Datei ist kein PDF, oder ihr Anfang ist beschädigt. Heimro nimmt PDF-Dateien bis {{megabytes}} MB und Fotos. Eine PDF-Datei wählen oder das Dokument fotografieren.',
    incomplete:
      'Das Ende der PDF-Datei fehlt, sie ist vermutlich nicht vollständig geladen. Die Datei noch einmal herunterladen oder exportieren und dann erneut wählen. Oder das Dokument fotografieren.',
    tooLarge:
      'Die PDF-Datei ist zu groß: Heimro nimmt Dateien bis {{megabytes}} MB. Eine kleinere Fassung wählen, zum Beispiel mit geringerer Auflösung gescannt oder in Teilen gespeichert. Oder die wichtigsten Seiten fotografieren.',
    empty:
      'Die gewählte Datei ist leer. Die Datei noch einmal herunterladen oder exportieren und dann erneut wählen. Oder das Dokument fotografieren.',
    readFailed:
      'Heimro konnte die gewählte Datei nicht prüfen, weil sie sich gerade nicht lesen lässt. Die Datei erneut wählen. Klappt es wieder nicht, eine andere Kopie der Datei wählen oder das Dokument fotografieren.',
    action: {
      pickAgain: 'Datei erneut wählen',
      manageStorage: 'Speicher verwalten',
    },
  },
  // The labels of a photo's stage (spec F2, `photo.stage`); one per value of `PHOTO_STAGES`.
  photoStage: {
    shell: 'Rohbau',
    before_plaster: 'Vor dem Verputzen',
    finished: 'Fertig',
  },
  // A wall photo in full view (#140): zoom, pan, page through the photos of the wall. The
  // numbers and the date come formatted (`format`); the note is shown as it is, never through t().
  photoViewer: {
    title: 'Foto',
    close: 'Schließen',
    previous: 'Vorheriges Foto',
    next: 'Nächstes Foto',
    position: 'Foto {{position}} von {{total}}',
    takenAt: 'Aufgenommen am {{date}}',
    imageLabel: 'Foto {{position}} von {{total}}, {{stage}}, aufgenommen am {{date}}',
    imageHint:
      'Mit zwei Fingern oder doppeltem Tippen vergrößern. Zum vorigen oder nächsten Foto nach rechts oder links wischen.',
    fileUnreadableTitle: 'Foto kann nicht angezeigt werden',
    fileUnreadable:
      'Die Bilddatei dieses Fotos fehlt auf dem Gerät oder lässt sich nicht lesen. Stufe, Datum und Notiz sind weiter gespeichert, Heimro hat nichts verändert. Erneut versuchen. Klappt es wieder nicht, den Support kontaktieren.',
    retry: 'Erneut versuchen',
    delete: 'Foto löschen',
    // What a screen reader says for "Foto löschen" (#164).
    deleteLabel: 'Foto {{position}} von {{total}} löschen',
    // A photo has no name: the delete dialog's title names it by its date.
    deleteName: 'Foto vom {{date}}',
    // Opens the photo editor with the markings of the shown photo (#219).
    markings: 'Markierungen',
    markingsLabel: 'Markierungen auf Foto {{position}} von {{total}} ansehen',
  },
  // The labels of a utility a marking shows (spec F4, `annotation.utility_type`); one per value
  // of `UTILITY_TYPES`. Shown next to the colour, so the colour is never the only difference.
  utilityType: {
    power: 'Strom',
    water_cold: 'Kaltwasser',
    water_hot: 'Warmwasser',
    heating: 'Heizung',
    sewage: 'Abwasser',
    network: 'Netzwerk',
    gas: 'Gas',
    other: 'Sonstige',
  },
  // The photo editor (#219): a wall photo with its markings, zoom and pan. Opened from the full
  // view and the wall detail. The date comes formatted (`format.date`).
  photoEditor: {
    title: 'Markierungen',
    close: 'Schließen',
    imageLabel: 'Foto vom {{date}}, {{stage}}, mit seinen Markierungen',
    imageHint:
      'Mit zwei Fingern oder doppeltem Tippen vergrößern, vergrößert mit einem Finger verschieben.',
    fileUnreadableTitle: 'Foto kann nicht angezeigt werden',
    fileUnreadable:
      'Die Bilddatei dieses Fotos fehlt auf dem Gerät oder lässt sich nicht lesen. Die Markierungen sind weiter gespeichert, Heimro hat nichts verändert. Erneut versuchen. Klappt es wieder nicht, den Support kontaktieren.',
    retry: 'Erneut versuchen',
    empty: 'Auf diesem Foto ist noch nichts eingezeichnet.',
    legendTitle: 'Leitungen auf diesem Foto',
    // One line of the legend: the utility's label next to its colour. `count` picks the plural
    // form, `number` is the count formatted with `format.number`.
    legendEntry_one: '{{utility}}: {{number}} Markierung',
    legendEntry_other: '{{utility}}: {{number}} Markierungen',
    // Markings whose stored points break their format (ADR-0041 §6): not drawn, nothing changed.
    invalid_one:
      'Eine Markierung auf diesem Foto ist beschädigt und wird nicht angezeigt. Das Foto und die anderen Markierungen sind unverändert. Ein Neustart von Heimro kann helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen. Bleibt der Hinweis, den Support kontaktieren.',
    invalid_other:
      '{{number}} Markierungen auf diesem Foto sind beschädigt und werden nicht angezeigt. Das Foto und die anderen Markierungen sind unverändert. Ein Neustart von Heimro kann helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen. Bleibt der Hinweis, den Support kontaktieren.',
    // Shown instead of the drawing tools until confirmed, then never again on this device (#286).
    // It never says that a place is safe to drill (LEITLINIE.md).
    firstDrawing: {
      title: 'Vor der ersten Zeichnung',
      text: 'Die Zeichnung ist die eigene Dokumentation. Leitungen können in der Wand anders liegen als eingezeichnet. Vor dem Bohren die Stelle immer mit einem Leitungssucher prüfen.',
      confirm: 'Verstanden',
    },
    // Drawing a line or polyline (#220) or setting a point (#221): the utility and shape to choose,
    // what the next tap does, and the steps after a save that did not land. A failed save itself
    // uses `dataAccess.error`.
    draw: {
      title: 'Leitung einzeichnen',
      utilityLabel: 'Leitungstyp',
      kindLabel: 'Form',
      kind: {
        line: 'Linie',
        polyline: 'Polylinie',
        point: 'Punkt',
      },
      // A point's label (#221); the chosen text is stored as the marking's `label`.
      pointLabelLabel: 'Bezeichnung',
      pointLabel: {
        socket: 'Steckdose',
        connection: 'Anschluss',
        valve: 'Ventil',
      },
      hint: {
        chooseUtility: 'Einen Leitungstyp wählen, dann auf das Foto tippen.',
        lineStart: 'Auf den Anfang der Leitung tippen.',
        lineEnd: 'Auf das Ende der Leitung tippen. Die Linie wird dann gespeichert.',
        polylineStart: 'Auf den Anfang der Leitung tippen, dann auf jede Ecke.',
        // `count` picks the plural form, `number` is the count formatted with `format.number`.
        polylineNext_one:
          '{{number}} Punkt gesetzt. Auf die nächste Ecke oder das Ende der Leitung tippen.',
        polylineNext_other:
          '{{number}} Punkte gesetzt. Auf die nächste Ecke tippen oder mit „Fertig“ speichern.',
        polylineFull:
          'Eine Polylinie hat höchstens {{max}} Punkte. Mit „Fertig“ speichern und den Rest als neue Polylinie zeichnen.',
        pointChooseLabel: 'Eine Bezeichnung wählen, dann auf die Stelle im Foto tippen.',
        point: 'Auf die Stelle im Foto tippen. Der Punkt wird dann gespeichert.',
      },
      finish: 'Fertig',
      discard: 'Verwerfen',
      saveAgain: 'Erneut speichern',
      notSaved:
        'Die Leitung ist nicht gespeichert, die anderen Markierungen sind unverändert. Erneut speichern oder verwerfen.',
      notSavedPoint:
        'Der Punkt ist nicht gespeichert, die anderen Markierungen sind unverändert. Erneut speichern oder verwerfen.',
    },
    // One switch per utility (#225): shows or hides its markings in the editor only; nothing is
    // stored. `utility` is the label from `utilityType.*`.
    layers: {
      title: 'Ebenen',
      shown: '{{utility}} (sichtbar)',
      hidden: '{{utility}} (ausgeblendet)',
    },
    // What a tap on the photo does (#222): draw, or select a marking.
    modeLabel: 'Modus',
    mode: {
      draw: 'Zeichnen',
      select: 'Auswählen',
      calibrate: 'Referenzmaß',
    },
    // Setting the reference measure of a photo (#223): two points on a known length and that
    // length in cm. Numbers come formatted (`format.number`). A failed save uses
    // `dataAccess.error`.
    calibrate: {
      title: 'Referenzmaß setzen',
      none: 'Dieses Foto hat noch kein Referenzmaß. Ohne Referenzmaß zeigt Heimro keine Längen.',
      current:
        'Gespeichertes Referenzmaß: {{length}} cm. Ein neues ersetzt es, das bisherige liegt dann im Papierkorb.',
      invalid:
        'Das gespeicherte Referenzmaß ist beschädigt, deshalb zeigt Heimro keine Längen. Die Markierungen sind unverändert. Das Referenzmaß neu setzen.',
      hint: {
        start:
          'Auf den Anfang eines bekannten Maßes im Foto tippen, zum Beispiel auf einen Zollstock.',
        end: 'Auf das Ende des bekannten Maßes tippen.',
        length:
          'Die Länge zwischen den beiden Punkten eingeben und speichern. Ein weiterer Tipp auf das Foto setzt die Punkte neu.',
      },
      lengthLabel: 'Länge in cm',
      lengthPlaceholder: 'zum Beispiel 100',
      save: 'Referenzmaß speichern',
      saveAgain: 'Erneut speichern',
      discard: 'Verwerfen',
      notSaved:
        'Das Referenzmaß ist nicht gespeichert, das bisherige ist unverändert. Erneut speichern oder verwerfen.',
      issue: {
        points:
          'Es fehlen Punkte. Auf Anfang und Ende des bekannten Maßes im Foto tippen, dann speichern.',
        samePoints:
          'Beide Punkte liegen an derselben Stelle. Auf das Foto tippen und Anfang und Ende neu setzen.',
        required: 'Die Länge fehlt. Die Länge zwischen den beiden Punkten in cm eingeben.',
        invalid:
          'Die Länge ist keine Zahl. Nur Ziffern und höchstens ein Komma eingeben, zum Beispiel 12,5.',
        notPositive:
          'Die Länge muss größer als 0 cm sein. Die Länge zwischen den beiden Punkten eingeben.',
        outOfRange:
          'Die Länge muss zwischen {{min}} und {{max}} cm liegen. Die Länge anpassen oder ein anderes Maß wählen.',
        other:
          'Heimro kann dieses Referenzmaß nicht speichern. Die Punkte neu setzen und erneut speichern.',
      },
    },
    // Selecting, moving and deleting a marking (#222). A failed move uses `dataAccess.error`.
    select: {
      title: 'Markierung bearbeiten',
      hint: 'Auf eine Markierung tippen, um sie auszuwählen.',
      // The selected marking, named by its utility and shape.
      selected:
        'Ausgewählt: {{utility}}, {{kind}}. Zum Verschieben mit einem Finger ziehen. Beim Loslassen wird die neue Lage gespeichert.',
      // The title of the delete dialog: „{{name}}“ löschen?
      deleteName: '{{utility}}, {{kind}}',
      // The estimated length of a selected line or polyline (#223), from the photo's reference
      // measure, rounded and formatted with `format.number`. Never shown without one.
      length: 'Länge: ca. {{length}} cm',
      delete: 'Markierung löschen',
      deselect: 'Auswahl aufheben',
      discardMove: 'Verschieben verwerfen',
      // A move that did not land: the marking stays shown at its new place until one of these.
      movePending:
        'Die neue Lage ist nicht gespeichert, die anderen Markierungen sind unverändert. Erneut versuchen oder das Verschieben verwerfen.',
    },
    // The distances of the selected marking (#224). `number` is a distance formatted with
    // `format.number`, `max` the largest one. A failed save uses `dataAccess.error`.
    distance: {
      title: 'Abstände',
      none: 'Für diese Markierung ist noch kein Abstand eingegeben.',
      entry: '{{reference}}: {{number}} cm',
      // Takes the place of `number` in `entry` and `onPhoto` for a distance that came with a
      // transferred marking (#257).
      estimated: 'ca. {{number}}',
      referenceLabel: 'Gemessen ab',
      reference: {
        floor: 'Boden',
        ceiling: 'Decke',
        left: 'linke Wandkante',
        right: 'rechte Wandkante',
      },
      inputLabel: {
        floor: 'Abstand zum Boden in cm',
        ceiling: 'Abstand zur Decke in cm',
        left: 'Abstand zur linken Wandkante in cm',
        right: 'Abstand zur rechten Wandkante in cm',
      },
      save: 'Abstand speichern',
      // Next to the marking on the photo: short, with an arrow towards the edge.
      onPhoto: {
        floor: '↓ {{number}} cm',
        ceiling: '↑ {{number}} cm',
        left: '← {{number}} cm',
        right: '→ {{number}} cm',
      },
      problem: {
        empty:
          'Kein Abstand eingegeben. Den Abstand in Zentimetern eingeben, zum Beispiel 30 oder 30,5.',
        notANumber:
          'Der Abstand ist keine Zahl. Nur Ziffern und höchstens ein Komma eingeben, ohne Einheit und ohne Tausenderpunkt, zum Beispiel 30,5.',
        negative: 'Ein Abstand kann nicht negativ sein. Einen Wert ab 0 cm eingeben.',
        tooLarge: 'Der Abstand ist größer als {{max}} cm. Einen Wert bis {{max}} cm eingeben.',
        tooPrecise:
          'Der Abstand hat mehr als eine Nachkommastelle oder einen Tausenderpunkt. Auf Millimeter genau eingeben, zum Beispiel 30,5 oder 1234.',
      },
    },
  },
  // Creating the property with a template (spec "Core flows" → Onboarding, step 2). The UI calls
  // a Property "Zuhause", as the overview does. The floor names are stored as the floors' names.
  onboarding: {
    title: 'Zuhause anlegen',
    intro:
      'Heimro kennt noch kein Haus und keine Wohnung. Einen Namen eingeben und eine Vorlage wählen. Mit einer Vorlage legt Heimro die Geschosse gleich mit an.',
    nameLabel: 'Name',
    namePlaceholder: 'zum Beispiel „Unser Haus“',
    templateLabel: 'Vorlage',
    template: {
      detachedHouse: 'Einfamilienhaus',
      apartment: 'Wohnung',
      empty: 'Leer',
    },
    // The floors a template creates, as the line under its label.
    templateFloors: 'Geschosse: {{names}}',
    emptyTemplateFloors: 'Ohne Geschosse. Sie lassen sich danach einzeln anlegen.',
    floorName: {
      basement: 'Keller',
      groundFloor: 'Erdgeschoss',
      upperFloor: 'Obergeschoss',
      attic: 'Dachgeschoss',
      apartment: 'Wohnung',
    },
    create: 'Zuhause anlegen',
    nameIssue: {
      required: 'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Unser Haus“.',
      tooLong:
        'Der Name ist {{actual}} Zeichen lang, erlaubt sind höchstens {{max}}. Den Namen kürzen.',
      invalidCharacters:
        'Der Name enthält unsichtbare Steuerzeichen, die Heimro nicht speichern kann, zum Beispiel aus einem kopierten Text. Den Namen neu eintippen.',
      invalid: 'Heimro kann diesen Namen nicht speichern. Den Namen ändern und erneut versuchen.',
    },
  },
  // The step after "Zuhause anlegen" (#298): the first room, then the camera. The suggestions, the
  // name field and its button are those of `roomCreate`.
  firstRoom: {
    title: 'Erster Raum',
    intro:
      'Neuer Raum in {{floor}}. Einen Vorschlag antippen, um den Raum gleich anzulegen, oder einen eigenen Namen eingeben. Danach öffnet sich die Kamera für das erste Foto.',
    floorLabel: 'Geschoss',
    noFloor:
      'Räume werden nach Geschossen geordnet. Zuerst ein Geschoss anlegen, zum Beispiel „Erdgeschoss“. Danach geht es hier mit dem ersten Raum weiter.',
    createFloor: 'Geschoss anlegen',
    skip: 'Überspringen',
  },
  // Changing name and address of the property (F1 point 1, #317), reached from the overview.
  // The name is a property's name as in the onboarding, so its issues use `onboarding.nameIssue`.
  propertyEdit: {
    title: 'Zuhause bearbeiten',
    intro: 'Name und Adresse ändern. Ein leeres Adressfeld entfernt die Adresse.',
    nameLabel: 'Name',
    addressLabel: 'Adresse (freiwillig)',
    save: 'Speichern',
    // After "Neu laden" found other values stored than the input; saving is open again. The save may
    // have landed and the input changed since, so never that nothing is saved (#753).
    notSaved:
      'Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind. Erneut „Speichern“ tippen.',
    addressIssue: {
      tooLong:
        'Die Adresse ist {{actual}} Zeichen lang, erlaubt sind höchstens {{max}}. Die Adresse kürzen.',
      invalidCharacters:
        'Die Adresse enthält unsichtbare Steuerzeichen, die Heimro nicht speichern kann, zum Beispiel aus einem kopierten Text. Die Adresse neu eintippen.',
      invalid:
        'Heimro kann diese Adresse nicht speichern. Die Adresse ändern und erneut versuchen.',
    },
  },
  // Creating a floor of the property (screen "Edit floor/room", F1 point 2). It goes to the end.
  // The suggestions are the onboarding's floor names the property does not have yet; without
  // one left, `intro` stands alone.
  floorCreate: {
    title: 'Geschoss anlegen',
    intro:
      'Neues Geschoss in {{property}}. Es kommt ans Ende; die Reihenfolge lässt sich unter „Geschosse bearbeiten“ ändern.',
    introWithSuggestions:
      'Neues Geschoss in {{property}}. Einen Vorschlag antippen, um das Geschoss gleich anzulegen, oder einen eigenen Namen eingeben. Es kommt ans Ende; die Reihenfolge lässt sich unter „Geschosse bearbeiten“ ändern.',
    suggestionHint: 'Legt das Geschoss mit diesem Namen an.',
    nameLabel: 'Name',
    save: 'Geschoss anlegen',
  },
  // Renaming a floor, reached from "Geschosse bearbeiten" (F1 point 2).
  floorRename: {
    title: 'Geschoss umbenennen',
    intro: 'Neuer Name für „{{floor}}“.',
    nameLabel: 'Name',
    save: 'Speichern',
  },
  // The text next to a floor's name field when the name is missing (`floorCreate`,
  // `floorRename`); every other issue of a name reads as the room's (`roomName.issue`).
  floorName: {
    issue: {
      required: 'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Erdgeschoss“.',
    },
  },
  // Sorting and renaming the floors (screen "Edit floor/room", F1 point 2). Each floor has its
  // own buttons, so a screen reader can move it without dragging; their labels for screen
  // readers (`…Of`) name the floor. `moved` is read out after each move.
  floorEdit: {
    title: 'Geschosse bearbeiten',
    intro: 'In dieser Reihenfolge stehen die Geschosse auf „Home“.',
    noFloors: 'Noch keine Geschosse. Mit „Geschoss anlegen“ das erste anlegen.',
    moveUp: 'Nach oben',
    moveUpOf: '{{floor}} nach oben verschieben',
    moveDown: 'Nach unten',
    moveDownOf: '{{floor}} nach unten verschieben',
    rename: 'Umbenennen',
    renameOf: '{{floor}} umbenennen',
    moved: '{{floor}} steht jetzt an Stelle {{position}} von {{total}}.',
    create: 'Geschoss anlegen',
  },
  // Deleting a Property, Floor or Room with its content (#37; spec → "Edge cases": the dialog
  // names how many items go along, everything goes to the trash). `count` names one table each,
  // in `features/trash/cascade-delete.ts`; a table without a key there is not named.
  // `confirmTitle` and the `…Of` labels take the item's name as typed by the user.
  cascadeDelete: {
    confirmTitle: '„{{name}}“ löschen?',
    message: {
      // A Photo's dialog names only what is drawn on it (#164).
      photo: {
        withItems:
          'Das Foto kommt mit allem, was darauf eingezeichnet ist, in den Papierkorb: {{items}}. Von dort lässt sich alles wiederherstellen.',
        empty: 'Das Foto kommt in den Papierkorb. Von dort lässt es sich wiederherstellen.',
      },
      // A marking's dialog names its measurements (#222); the photo stays as it is.
      annotation: {
        withItems:
          'Die Markierung kommt mit ihren Maßen in den Papierkorb: {{items}}. Das Foto bleibt unverändert. Vom Papierkorb aus lässt sich alles wiederherstellen.',
        empty:
          'Die Markierung kommt in den Papierkorb. Das Foto bleibt unverändert. Von dort lässt sie sich wiederherstellen.',
      },
      property: {
        withItems:
          'Das Zuhause kommt mit allem, was dazugehört, in den Papierkorb: {{items}}. Von dort lässt sich alles wiederherstellen.',
        empty: 'Das Zuhause kommt in den Papierkorb. Von dort lässt es sich wiederherstellen.',
      },
      floor: {
        withItems:
          'Das Geschoss kommt mit allem, was darin ist, in den Papierkorb: {{items}}. Von dort lässt sich alles wiederherstellen.',
        empty: 'Das Geschoss kommt in den Papierkorb. Von dort lässt es sich wiederherstellen.',
      },
      room: {
        withItems:
          'Der Raum kommt mit allem, was darin ist, in den Papierkorb: {{items}}. Von dort lässt sich alles wiederherstellen.',
        empty: 'Der Raum kommt in den Papierkorb. Von dort lässt er sich wiederherstellen.',
      },
      // The dialog of a Wall always names its photos, also when there are none (#163):
      // `withItemsNoPhotos` and `empty` say so, `withItems` has the photo count in `items`.
      wall: {
        withItems:
          'Die Wand kommt mit allem, was zu ihr gehört, in den Papierkorb: {{items}}. Von dort lässt sich alles wiederherstellen.',
        withItemsNoPhotos:
          'Die Wand hat keine Fotos und kommt mit allem, was zu ihr gehört, in den Papierkorb: {{items}}. Von dort lässt sich alles wiederherstellen.',
        empty:
          'Die Wand hat keine Fotos und kommt in den Papierkorb. Von dort lässt sie sich wiederherstellen.',
      },
      // Nothing goes along with a contact or a device, so their dialogs name what stays (#481).
      contact:
        'Der Kontakt kommt in den Papierkorb. Von dort lässt er sich wiederherstellen. Dokumente und Geräte, die mit ihm verknüpft sind, bleiben. An den Dokumenten steht weiter der Firmenname als Text, ohne Firma der Name.',
      device: {
        documents_one:
          'Das Gerät kommt in den Papierkorb. Von dort lässt es sich wiederherstellen. {{number}} Dokument, das mit ihm verknüpft ist, bleibt.',
        documents_other:
          'Das Gerät kommt in den Papierkorb. Von dort lässt es sich wiederherstellen. {{number}} Dokumente, die mit ihm verknüpft sind, bleiben.',
        noDocuments:
          'Das Gerät kommt in den Papierkorb. Von dort lässt es sich wiederherstellen. Mit ihm ist kein Dokument verknüpft.',
        // The documents could not be counted.
        documentsUnknown:
          'Das Gerät kommt in den Papierkorb. Von dort lässt es sich wiederherstellen. Dokumente, die mit ihm verknüpft sind, bleiben.',
      },
      document: {
        withItems:
          'Das Dokument kommt mit allem, was dazugehört, in den Papierkorb: {{items}}. Von dort lässt sich alles wiederherstellen.',
        empty: 'Das Dokument kommt in den Papierkorb. Von dort lässt es sich wiederherstellen.',
      },
    },
    count: {
      floor_one: '{{number}} Geschoss',
      floor_other: '{{number}} Geschosse',
      room_one: '{{number}} Raum',
      room_other: '{{number}} Räume',
      wall_one: '{{number}} Wand',
      wall_other: '{{number}} Wände',
      photo_one: '{{number}} Foto',
      photo_other: '{{number}} Fotos',
      material_one: '{{number}} Material',
      material_other: '{{number}} Materialien',
      device_one: '{{number}} Gerät',
      device_other: '{{number}} Geräte',
      document_one: '{{number}} Dokument',
      document_other: '{{number}} Dokumente',
      reminder_one: '{{number}} Erinnerung',
      reminder_other: '{{number}} Erinnerungen',
      event_one: '{{number}} Ereignis',
      event_other: '{{number}} Ereignisse',
      contact_one: '{{number}} Kontakt',
      contact_other: '{{number}} Kontakte',
      // Named only in the dialog of a Photo (#164).
      annotation_one: '{{number}} Einzeichnung',
      annotation_other: '{{number}} Einzeichnungen',
      measurement_one: '{{number}} Maß',
      measurement_other: '{{number}} Maße',
    },
    // Replaces `dataAccess.error.notSavedTitle` when deleting failed: nothing was deleted.
    failedTitle: 'Nicht gelöscht',
    // Replaces `dataAccess.error.maybeSavedTitle` when the COMMIT of the delete reported an error.
    maybeDeletedTitle: 'Löschen nicht bestätigt',
    // Delete wording of `dataAccess.error.writesBlocked` and `dataAccess.error.commitUncertain`,
    // which end in "erneut speichern".
    writesBlocked:
      'Gerade stellt Heimro Daten aus einem Backup wieder her oder schreibt die Daten für den Support. Solange das läuft, ändert Heimro keine Daten. Es wurde nichts gelöscht. Warten, bis der Vorgang abgeschlossen ist, dann erneut versuchen.',
    commitUncertain:
      'Beim Abschließen des Löschens hat das Gerät einen Fehler gemeldet. Der Eintrag liegt vielleicht trotzdem im Papierkorb. Neu laden und prüfen, ob er noch da ist. Ist er noch da, erneut löschen.',
    // The item was gone already (in the trash or deleted on another screen).
    alreadyGone:
      'Der Eintrag ist schon gelöscht oder liegt im Papierkorb. Es wurde nichts geändert. Neu laden, um den aktuellen Stand zu sehen.',
    action: {
      cancel: 'Abbrechen',
      delete: 'Löschen',
      close: 'Schließen',
    },
    deleteProperty: 'Zuhause löschen',
    deleteRoom: 'Raum löschen',
    deleteFloor: 'Löschen',
    deleteFloorOf: '{{floor}} löschen',
    deleteWall: 'Wand löschen',
    // What a screen reader says for "Wand löschen" of one Wall row.
    deleteWallOf: '{{wall}} löschen',
    // On the pages of the three (#481).
    deleteContact: 'Kontakt löschen',
    deleteDevice: 'Gerät löschen',
    deleteDocument: 'Dokument löschen',
  },
  // The four tabs of the spec ("Screens and navigation"), in their order. A tab whose area is
  // not built yet shows its `comingLater` text instead of content (founder decision Q1 (b), #204).
  tabs: {
    home: { title: 'Home' },
    search: {
      title: 'Suche',
      comingLater: 'Die Suche ist noch in Arbeit und kommt mit einem der nächsten Updates.',
    },
    documents: { title: 'Dokumente' },
    more: {
      title: 'Mehr',
      // The entries of the More tab (#189); `comingLater` stays below them.
      trash: 'Papierkorb',
      trashHint: 'Zeigt, was gelöscht wurde.',
      backup: 'Backup und Wiederherstellung',
      backupHint: 'Erstellt eine Kopie aller Daten und gibt sie weiter.',
      comingLater:
        'Weitere Funktionen wie Einstellungen und Export sind noch in Arbeit und kommen mit einem der nächsten Updates.',
    },
  },
  // The Documents tab (#471): its three sections, each a list with a text for the empty one.
  // Dates, amounts and counts come formatted (`format`).
  documentsTab: {
    // What a screen reader says for the row of the three sections.
    sections: 'Bereiche',
    section: { documents: 'Dokumente', devices: 'Geräte', contacts: 'Kontakte' },
    noPropertyTitle: 'Noch kein Zuhause',
    noProperty:
      'Dokumente, Geräte und Kontakte gehören zu einem Zuhause. Zuerst das Zuhause anlegen.',
    createProperty: 'Zuhause anlegen',
    documentsEmptyTitle: 'Noch keine Dokumente',
    documentsEmpty:
      'Hier stehen Angebote, Verträge, Rechnungen und Anleitungen, neueste zuerst. Mit „+ Dokument“ das erste hinzufügen.',
    // The button above the documents; screen readers hear `createDocumentLabel`.
    createDocument: '+ Dokument',
    createDocumentLabel: 'Dokument hinzufügen',
    devicesEmptyTitle: 'Noch keine Geräte',
    devicesEmpty:
      'Hier stehen die Geräte im Zuhause mit ihrem Raum, zum Beispiel Heizung oder Waschmaschine. Mit „+ Gerät“ das erste anlegen.',
    // The button above the devices; screen readers hear `createDeviceLabel`.
    createDevice: '+ Gerät',
    createDeviceLabel: 'Gerät anlegen',
    // Read by screen readers after a device's row.
    deviceHint: 'Öffnet das Gerät.',
    contactsEmptyTitle: 'Noch keine Kontakte',
    contactsEmpty:
      'Hier stehen Handwerker und Firmen mit ihrem Gewerk. Mit „+ Kontakt“ den ersten anlegen.',
    // The button above the contacts; screen readers hear `createContactLabel`.
    createContact: '+ Kontakt',
    createContactLabel: 'Kontakt anlegen',
    // Read by screen readers after a contact's row.
    contactHint: 'Öffnet den Kontakt.',
    // Read by screen readers after a document's row.
    documentHint: 'Öffnet das Dokument.',
    // A document without a date; it stands below the dated ones.
    undated: 'Ohne Datum',
    // A device that stands in no room.
    deviceWithoutRoom: 'Keinem Raum zugeordnet',
    // A room whose name another room has as well, told apart by its floor.
    roomOnFloor: '{{room}} ({{floor}})',
    filterByKind: 'Nach Art filtern',
    filterByRoom: 'Nach Raum filtern',
    allKinds: 'Alle Arten',
    allRooms: 'Alle Räume',
    withoutRoom: 'Ohne Raum',
    filtered: 'Gefiltert: {{shown}} von {{total}}',
    resetFilter: 'Filter zurücksetzen',
    noMatchTitle: 'Kein Dokument passt zum Filter',
    noMatch: 'Eine andere Art oder einen anderen Raum wählen oder den Filter zurücksetzen.',
  },
  // The warranties by their end (#480), and the button above the documents that leads there. Days
  // and numbers come formatted (`format`). Says nothing about what the law grants.
  warranties: {
    title: 'Garantien',
    // The button while no warranty ends soon, else `endingSoon`; screen readers hear the `…Label`.
    open: 'Garantien',
    openLabel: 'Garantien anzeigen',
    endingSoon_one: '{{number}} Garantie endet in den nächsten {{days}} Tagen',
    endingSoon_other: '{{number}} Garantien enden in den nächsten {{days}} Tagen',
    endingSoonLabel_one:
      '{{number}} Garantie endet in den nächsten {{days}} Tagen. Garantien anzeigen',
    endingSoonLabel_other:
      '{{number}} Garantien enden in den nächsten {{days}} Tagen. Garantien anzeigen',
    group: {
      soon: 'Endet in den nächsten {{days}} Tagen',
      running: 'Läuft noch',
      expired: 'Abgelaufen',
    },
    // In a row; the day is the last one of the warranty.
    ends: 'Endet am {{day}}',
    ended: 'Endete am {{day}}',
    emptyTitle: 'Noch keine Garantien',
    empty:
      'Hier steht jedes Dokument mit einem Garantieende, zum Beispiel eine Rechnung. Dafür beim Hinzufügen oder Bearbeiten eines Dokuments „Garantie bis“ ausfüllen.',
  },
  // The labels of a document's kind (F5, `document.kind`, ADR-0059); one per value of
  // `DOCUMENT_KINDS`.
  documentKind: {
    quote: 'Angebot',
    contract: 'Vertrag',
    invoice: 'Rechnung',
    manual: 'Anleitung',
    other: 'Sonstiges',
  },
  // The labels of a contact's trade (F9, `contact.trade`); one per value of `CONTACT_TRADES`.
  contactTrade: {
    electrical: 'Elektro',
    plumbing: 'Sanitär',
    heating: 'Heizung',
    painting: 'Maler',
    tiling: 'Fliesen',
    flooring: 'Bodenbelag',
    carpentry: 'Tischler und Zimmerer',
    roofing: 'Dach',
    chimney_sweep: 'Schornsteinfeger',
    drywall_masonry: 'Trockenbau und Maurer',
    windows: 'Fenster',
    other: 'Sonstiges',
  },
  // Creating and changing a contact (F9, #472), reached from the contacts of the Documents tab.
  contactForm: {
    createTitle: 'Kontakt anlegen',
    editTitle: 'Kontakt bearbeiten',
    intro: 'Nötig sind nur Name und Gewerk, alles andere ist freiwillig.',
    label: {
      name: 'Name',
      company: 'Firma',
      trade: 'Gewerk',
      phone: 'Telefon',
      email: 'E-Mail',
      website: 'Website',
      note: 'Notiz',
    },
    save: 'Speichern',
    // Next to a field: why it was not saved, and how to fix it.
    issue: {
      noName: 'Der Name fehlt. Einen Namen eingeben, zum Beispiel den der Firma.',
      noTrade: 'Das Gewerk fehlt. Eines antippen; passt keines, „Sonstiges“ wählen.',
      tooLong:
        'Der Text ist {{actual}} Zeichen lang, erlaubt sind höchstens {{max}}. Den Text kürzen.',
      invalidCharacters:
        'Der Text enthält unsichtbare Steuerzeichen, die Heimro nicht speichern kann, zum Beispiel aus einem kopierten Text. Den Text neu eintippen.',
      invalid: 'Heimro kann diese Angabe nicht speichern. Die Angabe ändern und erneut versuchen.',
    },
    // Next to a field whose value is saved as it is but that no app can open later (#473).
    hint: {
      phone:
        'So kann Heimro die Nummer später nicht anrufen. Nur eine Nummer eingeben, zum Beispiel 030 23125000, und alles andere in die Notiz schreiben. Speichern geht trotzdem.',
      email:
        'So kann Heimro später keine E-Mail schreiben. Genau eine Adresse eingeben, zum Beispiel name@example.org. Speichern geht trotzdem.',
      website:
        'So kann Heimro die Website später nicht öffnen. Nur die Adresse eingeben, zum Beispiel www.example.org. Speichern geht trotzdem.',
    },
    // Above the save button, as the marked fields may be out of view; `fields` lists their labels.
    refused: 'Nicht gespeichert. Diese Angaben prüfen: {{fields}}.',
    // After "Neu laden" found other values stored than the input; saving is open again. The save may
    // have landed and the input changed since, so never that nothing is saved (#750).
    notSaved:
      'Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind. Erneut „Speichern“ tippen.',
  },
  // The page of a contact (F9, #473); its fields are labelled as in `contactForm.label`.
  contactDetail: {
    title: 'Kontakt',
    edit: 'Bearbeiten',
    open: { phone: 'Anrufen', email: 'E-Mail schreiben', website: 'Website öffnen' },
    // In place of the button, for a value the app does not open.
    notOpenable: {
      phone:
        'Diese Nummer kann Heimro nicht sicher anrufen. Lange darauf tippen, um sie zu kopieren, oder unter „Bearbeiten“ nur eine Nummer eintragen.',
      email:
        'An diese Adresse kann Heimro nicht sicher schreiben. Lange darauf tippen, um sie zu kopieren, oder unter „Bearbeiten“ genau eine Adresse eintragen.',
      website:
        'Diese Website kann Heimro nicht sicher öffnen. Lange darauf tippen, um sie zu kopieren, oder unter „Bearbeiten“ nur die Adresse eintragen.',
    },
    // After a tap on a button when no app opened; `value` is the number or address as stored.
    notOpened: {
      phoneTitle: 'Anruf nicht gestartet',
      phone:
        'Es hat sich keine App zum Telefonieren geöffnet. Vielleicht gibt es auf diesem Gerät keine. Erneut versuchen oder die Nummer mit einem anderen Telefon anrufen: {{value}}',
      emailTitle: 'E-Mail nicht geöffnet',
      email:
        'Es hat sich keine E-Mail-App geöffnet. Vielleicht ist auf diesem Gerät keine eingerichtet. Eine einrichten und erneut versuchen oder von einem anderen Gerät schreiben: {{value}}',
      websiteTitle: 'Website nicht geöffnet',
      website:
        'Es hat sich kein Browser geöffnet. Vielleicht gibt es auf diesem Gerät keinen. Einen installieren und erneut versuchen oder die Website auf einem anderen Gerät öffnen: {{value}}',
      retry: 'Erneut versuchen',
      close: 'Schließen',
    },
    // What is linked to the contact. The total counts invoices only.
    documents: 'Dokumente',
    noDocuments: 'Mit diesem Kontakt ist kein Dokument verknüpft.',
    devices: 'Geräte',
    noDevices: 'Mit diesem Kontakt ist kein Gerät verknüpft.',
    invoiceTotal: 'Summe der Rechnungen: {{amount}}',
    invoicesWithoutAmount_one: '{{number}} Rechnung ohne Betrag',
    invoicesWithoutAmount_other: '{{number}} Rechnungen ohne Betrag',
  },
  // The page of a device (F5, #474). The labels of its details are those of `deviceForm.label`.
  deviceDetail: {
    title: 'Gerät',
    edit: 'Bearbeiten',
    documents: 'Dokumente',
    noDocuments: 'Mit diesem Gerät ist kein Dokument verknüpft.',
  },
  // Creating and changing a device (F5, #474), reached from the devices of the Documents tab. A text
  // that is too long or has control characters shares the texts of `contactForm.issue`.
  deviceForm: {
    createTitle: 'Gerät anlegen',
    editTitle: 'Gerät bearbeiten',
    intro: 'Nötig ist nur der Name, alles andere ist freiwillig.',
    label: {
      name: 'Name',
      manufacturer: 'Hersteller',
      model: 'Modell',
      serialNumber: 'Seriennummer',
      installedAt: 'Einbaudatum',
      roomId: 'Raum',
      contactId: 'Eingebaut von',
      note: 'Notiz',
    },
    save: 'Speichern',
    // Below the day of installation while nothing is wrong with it.
    dayHint: 'Als Tag.Monat.Jahr, zum Beispiel 03.02.2027.',
    // Next to a field: why it was not saved, and how to fix it.
    issue: {
      noName: 'Der Name fehlt. Einen Namen eingeben, zum Beispiel Waschmaschine.',
      dayUnreadable:
        'Heimro kann dieses Datum nicht lesen. Tag, Monat und Jahr mit Punkten eingeben, zum Beispiel 03.02.2027.',
      dayShortYear: 'Das Jahr hat nur zwei Ziffern. Alle vier eingeben, zum Beispiel 03.02.2027.',
      dayInvalid: 'Diesen Tag gibt es im Kalender nicht. Tag und Monat prüfen.',
      dayOutOfRange: 'Das Datum liegt nicht zwischen {{min}} und {{max}}. Das Jahr prüfen.',
      roomGone:
        'Diesen Raum gibt es nicht mehr, zum Beispiel weil er gelöscht wurde. Einen anderen Raum wählen oder „Kein Raum“.',
      contactGone:
        'Diesen Kontakt gibt es nicht mehr, zum Beispiel weil er gelöscht wurde. Einen anderen Kontakt wählen oder „Kein Kontakt“.',
    },
    // Below the room once another one is chosen, before saving; the count comes formatted.
    movesDocuments: {
      known_one: 'Beim Speichern wechselt {{number}} Dokument dieses Geräts mit.',
      known_other: 'Beim Speichern wechseln {{number}} Dokumente dieses Geräts mit.',
      // The documents could not be counted.
      unknown: 'Hat dieses Gerät Dokumente, wechseln sie beim Speichern mit.',
    },
    // Below the contact while the linked one is in the trash.
    contactInTrash:
      'Der bisherige Kontakt ist gelöscht. Die Verknüpfung bleibt, bis hier etwas anderes gewählt wird.',
    // Above the save button, as the marked fields may be out of view; `fields` lists their labels.
    refused: 'Nicht gespeichert. Diese Angaben prüfen: {{fields}}.',
    // Above the save button: what the input belongs to was deleted while the form was open.
    gone: {
      device:
        'Nicht gespeichert. Dieses Gerät wurde inzwischen gelöscht. Die Eingaben bleiben hier stehen. Liegt das Gerät noch im Papierkorb, es unter „Mehr“ wiederherstellen, dann hier erneut „Speichern“ tippen.',
      property:
        'Nicht gespeichert. Das Zuhause wurde inzwischen gelöscht. Die Eingaben bleiben hier stehen. Liegt das Zuhause noch im Papierkorb, es unter „Mehr“ wiederherstellen, dann hier erneut „Speichern“ tippen.',
    },
    // After "Neu laden" found other values stored than the input; saving is open again. The save may
    // have landed and the input changed since, so never that nothing is saved (#750).
    notSaved:
      'Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind. Erneut „Speichern“ tippen.',
  },
  // The page of a document (F5, #475). The labels of its other details are those of
  // `documentForm.label`.
  documentDetail: {
    title: 'Dokument',
    edit: 'Bearbeiten',
    // The amount comes with its currency sign.
    amount: 'Betrag',
    room: 'Raum',
    device: 'Gerät',
    // Above the reason why the linked contact could not be read.
    contact: 'Kontakt',
    openRoom: 'Raum öffnen',
    openDevice: 'Gerät öffnen',
    openContact: 'Kontakt öffnen',
  },
  // The photo of a document as preview on its page and in full view (#478, ADR-0060 §5).
  documentPhoto: {
    title: 'Foto des Dokuments',
    // What a screen reader says.
    imageLabel: 'Foto des Dokuments {{title}}',
    openHint: 'Öffnet das Foto groß, mit Zoom.',
    zoomHint: 'Mit zwei Fingern oder doppeltem Tippen vergrößern.',
    close: 'Schließen',
    unreadableTitle: 'Foto kann nicht angezeigt werden',
    unreadable:
      'Die Bilddatei dieses Dokuments fehlt auf dem Gerät oder lässt sich nicht lesen. Die Angaben sind weiter gespeichert und lassen sich ändern, Heimro hat nichts gelöscht. Gibt es das Foto noch an einem anderen Ort, es als neues Dokument hinzufügen.',
    retry: 'Erneut versuchen',
  },
  // Opening the PDF of a document from its page (#478, ADR-0060 §5). On Android another app shows it.
  documentOpen: {
    // iOS. The labels are what a screen reader says.
    open: 'Öffnen',
    openLabel: 'PDF öffnen',
    // Android.
    openInOtherApp: 'In anderer App öffnen',
    openInOtherAppLabel: 'PDF in anderer App öffnen',
    // While a backup, say, holds the data.
    waiting:
      'Heimro beendet noch einen anderen Vorgang. Das PDF öffnet sich gleich danach. Diese Seite geöffnet lassen: Wer sie verlässt, bricht das Öffnen ab.',
    preparing: 'PDF wird vorbereitet …',
    // Android, before every opening.
    notice: {
      title: 'PDF in anderer App öffnen?',
      message:
        'Die Datei verlässt Heimro dabei unverschlüsselt und unverändert. Die App, die sie öffnet, kann sie lesen. Ist eine App als Standard festgelegt oder nur eine passende installiert, bestimmt Android die App, ohne zu fragen.',
      confirm: 'Öffnen',
      cancel: 'Abbrechen',
    },
    // The button to open stays below each of these; nothing was deleted.
    problem: {
      title: 'PDF nicht geöffnet',
      fileMissing:
        'Die PDF-Datei dieses Dokuments fehlt auf dem Gerät. Die Angaben sind weiter gespeichert und lassen sich ändern. Gibt es das PDF noch an einem anderen Ort, es dort öffnen oder als neues Dokument hinzufügen.',
      contentMismatch:
        'Die gespeicherte Datei ist kein vollständiges PDF, deshalb öffnet Heimro sie nicht. Die Angaben sind weiter gespeichert und lassen sich ändern. Gibt es das PDF noch an einem anderen Ort, es dort öffnen oder als neues Dokument hinzufügen.',
      tooLarge:
        'Die gespeicherte Datei ist zu groß: Heimro öffnet PDF-Dateien bis {{megabytes}} MB. Die Angaben sind weiter gespeichert und lassen sich ändern. Eine kleinere Fassung des PDFs als neues Dokument hinzufügen.',
      storageFull:
        'Auf dem Gerät ist zu wenig Speicher frei. Zum Öffnen müssen mindestens {{megabytes}} MB frei sein. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und das PDF erneut öffnen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      noViewer:
        'Keine App auf diesem Gerät kann PDF-Dateien anzeigen. Das Dokument ist weiter gespeichert. Eine App installieren oder aktivieren, die PDF-Dateien anzeigt, und das PDF erneut öffnen. Oder das Dokument teilen, zum Beispiel um es auf einem anderen Gerät anzusehen.',
      cannotPreview:
        'Das Gerät kann dieses PDF nicht anzeigen, vielleicht ist die Datei beschädigt. Das Dokument ist weiter gespeichert. Das Dokument teilen, um es in einer anderen App zu öffnen. Gibt es das PDF noch an einem anderen Ort, es dort öffnen oder als neues Dokument hinzufügen.',
      failed:
        'Beim Öffnen ist ein unerwarteter Fehler aufgetreten. Heimro hat an dem Dokument nichts verändert. Ist noch ein PDF geöffnet, es zuerst schließen, dann das PDF erneut öffnen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
    },
    manageStorage: 'Speicher verwalten',
    // Below `noViewer` and `cannotPreview`, next to "Teilen".
    closeMessage: 'Schließen',
  },
  // Sharing the file of a document, a photo or a PDF, from its page (#478, ADR-0060 §6).
  documentShare: {
    share: 'Teilen',
    // What a screen reader says for the button of the page.
    shareLabel: 'Dokument teilen',
    waiting:
      'Heimro beendet noch einen anderen Vorgang. Das Teilen beginnt gleich danach. Diese Seite geöffnet lassen: Wer sie verlässt, bricht das Teilen ab.',
    preparing: 'Dokument wird vorbereitet …',
    // Before every share.
    notice: {
      title: 'Dokument teilen?',
      message:
        'Die Datei verlässt Heimro dabei unverschlüsselt und unverändert. Die App, die im nächsten Schritt gewählt wird, kann sie lesen.',
      confirm: 'Teilen',
      cancel: 'Abbrechen',
    },
    // The title of the system's dialog.
    dialogTitle: 'Dokument teilen',
    // The button to share stays below each of these; nothing was deleted.
    problem: {
      title: 'Dokument nicht geteilt',
      fileMissing:
        'Die Datei dieses Dokuments fehlt auf dem Gerät. Die Angaben sind weiter gespeichert und lassen sich ändern. Gibt es die Datei noch an einem anderen Ort, sie von dort teilen oder als neues Dokument hinzufügen.',
      contentMismatch:
        'Die gespeicherte Datei ist unvollständig oder enthält etwas anderes als erwartet, deshalb teilt Heimro sie nicht. Die Angaben sind weiter gespeichert und lassen sich ändern. Gibt es die Datei noch an einem anderen Ort, sie von dort teilen oder als neues Dokument hinzufügen.',
      tooLarge:
        'Die gespeicherte Datei ist zu groß: Heimro teilt Dateien bis {{megabytes}} MB. Die Angaben sind weiter gespeichert und lassen sich ändern. Eine kleinere Fassung der Datei als neues Dokument hinzufügen.',
      storageFull:
        'Auf dem Gerät ist zu wenig Speicher frei. Zum Teilen müssen mindestens {{megabytes}} MB frei sein. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und das Dokument erneut teilen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      failed:
        'Heimro konnte das Teilen nicht öffnen oder die Datei nicht lesen. Heimro hat an dem Dokument nichts verändert. Das Dokument erneut teilen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
    },
  },
  // Changing the details of a document (F5, #475). A text that is too long or has control characters
  // shares the texts of `contactForm.issue`; a day, a contact or a room those of `deviceForm.issue`.
  documentForm: {
    editTitle: 'Dokument bearbeiten',
    intro: 'Nötig ist nur der Titel, alles andere ist freiwillig.',
    label: {
      title: 'Titel',
      kind: 'Art',
      vendor: 'Händler oder Handwerker',
      date: 'Datum',
      amountCents: 'Betrag in Euro',
      warrantyUntil: 'Garantie bis',
      contactId: 'Kontakt',
      roomId: 'Raum',
      deviceId: 'Gerät',
    },
    save: 'Speichern',
    // Below a field while nothing is wrong with it.
    amountHint: 'Cent mit Komma, zum Beispiel 1.234,56. Bei einer Gutschrift ein Minus davor.',
    // Below the vendor's name, which stands as a text while a contact is linked.
    vendorFromContact:
      'Der Name kommt vom verknüpften Kontakt. Mit „Kein Kontakt“ bleibt er als Text stehen und lässt sich ändern.',
    // Below the room while a device is chosen: it is always the room of the device.
    roomFromDevice: 'Vom Gerät übernommen: Ein Dokument gehört in den Raum seines Geräts.',
    // Below the contact, room or device while the linked one is in the trash.
    linkInTrash:
      'Der bisherige Eintrag ist gelöscht. Die Verknüpfung bleibt, bis hier etwas anderes gewählt wird.',
    // Choices that fill in the end of the warranty, counted from the date of the document.
    warrantyYears: {
      label: 'Garantie ab dem Datum des Dokuments',
      option: '{{number}} Jahre',
      noDate: 'Das Datum des Dokuments fehlt. Es oben eingeben und die Dauer dann erneut wählen.',
      unusableDate:
        'Das Datum des Dokuments stimmt noch nicht. Es oben prüfen und die Dauer dann erneut wählen.',
    },
    // Next to a field: why it was not saved, and how to fix it.
    issue: {
      noTitle: 'Der Titel fehlt. Einen Titel eingeben, zum Beispiel Rechnung Heizung.',
      warrantyBeforeDate:
        'Das Garantieende liegt vor dem Datum des Dokuments. Eines der beiden ändern.',
      amountAmbiguous:
        'Dieser Betrag lässt sich verschieden lesen. Cent immer mit Komma abtrennen, zum Beispiel 12,50 oder 1.234,00.',
      amountUnreadable:
        'Heimro kann diesen Betrag nicht lesen. Nur Ziffern eingeben, nach dem Komma höchstens zwei, zum Beispiel 12,50 oder 1.234,56.',
      amountOutOfRange: 'Der Betrag liegt nicht zwischen {{min}} und {{max}}. Den Betrag prüfen.',
      deviceGone:
        'Dieses Gerät gibt es nicht mehr, zum Beispiel weil es gelöscht wurde. Ein anderes Gerät wählen oder „Kein Gerät“.',
      // Below the room.
      otherRoom:
        'Das Gerät steht in einem anderen Raum. Unten das Gerät noch einmal wählen, dann übernimmt Heimro dessen Raum, oder „Kein Gerät“ wählen.',
    },
    // Above the save button, as the marked fields may be out of view; `fields` lists their labels.
    refused: 'Nicht gespeichert. Diese Angaben prüfen: {{fields}}.',
    // Above the save button: the document was deleted while the form was open.
    gone: 'Nicht gespeichert. Dieses Dokument wurde inzwischen gelöscht. Die Eingaben bleiben hier stehen. Liegt das Dokument noch im Papierkorb, es unter „Mehr“ wiederherstellen, dann hier erneut „Speichern“ tippen.',
    // After "Neu laden" found other values stored than the input; saving is open again. The save may
    // have landed and the input changed since, so never that nothing is saved (#750).
    notSaved:
      'Heimro hat nachgesehen: Hier stehen Eingaben, die noch nicht gespeichert sind. Erneut „Speichern“ tippen.',
  },
  // A field that opens a list to choose from (#474).
  choiceField: {
    change: 'Ändern',
    close: 'Schließen',
    // In place of the name of a choice that is not in the list, such as one deleted meanwhile.
    unavailable: 'Nicht verfügbar',
  },
  // Choosing the room and the contact of a device (#474) or a document, and its device (#475).
  linkField: {
    noDevice: 'Kein Gerät',
    newDevice: 'Neues Gerät',
    devicesEmpty: 'Noch keine Geräte. Mit „Neues Gerät“ das erste anlegen.',
    noRoom: 'Kein Raum',
    roomsEmpty: 'Noch keine Räume. Unter „Home“ lassen sich Räume anlegen.',
    noContact: 'Kein Kontakt',
    newContact: 'Neuer Kontakt',
    contactsEmpty: 'Noch keine Kontakte. Mit „Neuer Kontakt“ den ersten anlegen.',
  },
  // Asked before a form with unsaved input is left (#472).
  discardChanges: {
    title: 'Eingaben verwerfen?',
    // Some input may be stored by an earlier save, so never that none of it is (#750).
    unsaved:
      'Hier stehen Eingaben, die noch nicht gespeichert sind. Nach dem Verwerfen sind sie weg.',
    // After a save whose outcome is open.
    maybeSaved:
      'Vielleicht sind die Eingaben schon gespeichert. Nach dem Verwerfen zuerst nachsehen, ob sie da sind. Nur wenn sie fehlen, sie erneut eingeben.',
    keep: 'Weiter bearbeiten',
    discard: 'Verwerfen',
  },
  // The backup screen (#284). Failures of a backup are under `backupFailure` and `dataOperation`,
  // the question before a backup in safe mode under `safeModeBackupConfirmation`.
  backup: {
    title: 'Backup und Wiederherstellung',
    // The start of the ZIP's file name; the date and `.zip` follow. Plain ASCII, never a name or
    // address from the data, and never a name of `SUPPORT_FILE_BASE_NAMES` (ADR-0012 §6).
    fileName: 'Heimro-Backup',
    intro:
      'Ein Backup ist eine Kopie aller Daten in Heimro, mit Fotos, Dokumenten und Papierkorb. Es liegt zuerst nur auf diesem Gerät. Geht das Gerät verloren, ist auch das Backup weg. Deshalb jedes Backup teilen und an einem anderen Ort ablegen, zum Beispiel auf einem Computer.',
    unencrypted:
      'Das Backup ist nicht verschlüsselt und enthält alles, was in Heimro gespeichert ist. Wer die Datei hat, kann alles lesen. Nur dort ablegen, wo niemand Fremdes darankommt.',
    // Exception: a protected backup stays (ADR-0048, ADR-0054), here and in
    // `safeModeBackupConfirmation`.
    replaces:
      'Ein neues Backup ersetzt das vorherige auf diesem Gerät, außer es enthält vielleicht Daten, die auf dem Gerät fehlen.',
    // Choosing a backup file (#516) or a backup of the lists (#517) and starting its restore. The question
    // is `restoreConfirmation`, a file that could not be fetched `backupFilePick`, and what follows
    // `shownRestore`.
    restore: {
      intro:
        'Ein Backup wiederherstellen: eine Backup-Datei wählen, zum Beispiel aus „Dateien“, oder weiter unten ein Backup von diesem Gerät. Bevor Heimro Daten ersetzt, fragt es noch einmal nach.',
      start: 'Backup wiederherstellen',
      // For each intact backup of the lists; `name` is that of the list.
      listed: 'Wiederherstellen',
      listedLabel: '{{name}} wiederherstellen',
      // It is gone, another file has its name, or it cannot be read right now. Below `restoreStart.title`.
      listedChanged:
        'Dieses Backup liegt nicht mehr so auf dem Gerät, wie es in der Liste stand, oder Heimro kann es gerade nicht lesen. An den Daten in Heimro hat sich nichts geändert. Heimro liest die Listen auf dieser Seite neu. Steht das Backup dort noch, sein Datum ansehen und es erneut versuchen.',
      // Behind the file dialog, and while the chosen file is copied into the app.
      choosing:
        'Heimro lädt die gewählte Datei. Das kann bei vielen Fotos einige Minuten dauern. Diese Seite geöffnet lassen: Wer sie verlässt, bricht das Laden ab.',
      cancel: 'Abbrechen',
      // The result of an earlier restore is not confirmed, the start repair runs, or an error came before
      // the start. Below `restoreStart.title`.
      notStarted:
        'Vielleicht ist eine andere Wiederherstellung noch nicht abgeschlossen. Dieser Versuch hat an den Daten und an der gewählten Datei nichts geändert. Zeigt Heimro das Ergebnis einer Wiederherstellung an, es zuerst mit „Weiter“ bestätigen. Dann erneut versuchen, die Datei ist noch gewählt. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
      retry: 'Erneut versuchen',
      // After a restore that failed for too little storage, above `offer` (#291). Below
      // `restoreEnd.notRestoredTitle`.
      storageFull:
        'Für die Wiederherstellung war auf dem Gerät zu wenig Speicher frei. Die gewählte Backup-Datei behalten.',
      // Instead of it for one of the lists (#517), which `offer` never proposes then.
      storageFullListed:
        'Für die Wiederherstellung war auf dem Gerät zu wenig Speicher frei. Das Backup, das wiederhergestellt werden soll, nicht löschen: Heimro braucht es für den nächsten Versuch und schlägt es deshalb auch nicht vor.',
      // Instead of it if that one is gone, has changed or cannot be read right now (#719). In the last case it
      // is still needed, so the advice to keep it stands under that condition. Without `offer`: that could
      // propose the very one to choose now (#741).
      storageFullListedChanged:
        'Für die Wiederherstellung war auf dem Gerät zu wenig Speicher frei. Das Backup, das wiederhergestellt werden soll, liegt nicht mehr so auf dem Gerät, wie es in der Liste stand, oder Heimro kann es gerade nicht lesen. In der Liste nachsehen: Steht es dort noch, es behalten und die Wiederherstellung dort erneut starten. Sonst dort ein anderes Backup wählen.',
      fileStillChosen: 'Die Datei ist für den nächsten Versuch noch gewählt.',
      // After "Erneut versuchen" of a result, if the copy of the file is deleted already.
      fileGone: {
        title: 'Datei bitte erneut wählen',
        message:
          'Heimro hat seine Kopie der Backup-Datei schon gelöscht, damit sie nicht unverschlüsselt auf dem Gerät liegen bleibt. Die Backup-Datei selbst ist unverändert. Sie für den nächsten Versuch erneut wählen.',
      },
    },
    // The privacy text at the end of the screen (#292). The iOS device backup holds `data/` and every
    // `data.damaged-*` (ADR-0010, ADR-0029 §4), but not the backup folders and `snapshots/` (ADR-0039); the
    // Google backup is off (ADR-0010).
    privacy: {
      title: 'Datenschutz',
      content:
        'Backups sind nicht verschlüsselt. Sie enthalten alles, was in Heimro gespeichert ist: Fotos und Dokumente, alle Einträge, auch Kontaktdaten anderer Personen, den Papierkorb und den Änderungsverlauf. Wer die Datei hat, kann alles lesen. Auch alle Kopien, die auf diesem Gerät bleiben, sind nicht verschlüsselt.',
      leaves:
        'Heimro lädt nichts selbst hoch. Selbst erstellte Backups und Sicherheits-Backups verlassen dieses Gerät nur, wenn sie geteilt werden oder wenn ein Android-Gerät sie beim Einrichten eines neuen Telefons dorthin überträgt.',
      deviceBackupIos:
        'Auf dem iPhone sichert das Gerätebackup auch die Daten in Heimro, je nach Einstellung in iCloud. Beiseitegelegte Daten und unbenutzte Backups von dieser Seite können ebenfalls darin sein. Was in Heimro gelöscht wird, kann in einem älteren Gerätebackup noch stehen. Nicht darin sind selbst erstellte Backups, Sicherheits-Backups und die Kopien, die Heimro bei Updates speichert.',
      // The direct transfer to a new phone copies everything, also the backup folders, `snapshots/` and
      // data set aside: ADR-0010, consequences (Android 12 and higher), ADR-0049, ADR-0056.
      deviceBackupAndroid:
        'Auf Android sind die Daten in Heimro und alle Backups nicht im Google-Backup. Manche Geräte können sie aber beim Einrichten eines neuen Telefons direkt dorthin übertragen, zusammen mit allen Kopien auf diesem Gerät.',
      reading: 'Heimro sucht noch nach Backups und anderen Kopien auf diesem Gerät …',
      onDevice: 'Auf diesem Gerät liegen gerade:',
      manual_one: '{{count}} selbst erstelltes Backup',
      manual_other: '{{count}} selbst erstellte Backups',
      furtherCopies_one: '{{count}} weitere Kopie, die Heimro nicht prüfen kann',
      furtherCopies_other: '{{count}} weitere Kopien, die Heimro nicht prüfen kann',
      safety_one: '{{count}} Sicherheits-Backup',
      safety_other: '{{count}} Sicherheits-Backups',
      data_one: '{{count}} Eintrag mit beiseitegelegten Daten',
      data_other: '{{count}} Einträge mit beiseitegelegten Daten',
      unused_one: '{{count}} unbenutztes Backup aus einer unterbrochenen Wiederherstellung',
      unused_other: '{{count}} unbenutzte Backups aus unterbrochenen Wiederherstellungen',
      // Only about the lists: `pending.zip` can be there without being in one.
      none: 'In den Listen auf dieser Seite stehen gerade weder Backups noch beiseitegelegte Daten.',
      hidden:
        'Vielleicht liegen auf diesem Gerät weitere Backups oder Kopien, die Heimro gerade nicht lesen und deshalb nicht zählen kann.',
      // A protected backup is never replaced (ADR-0048, ADR-0054). A restore replaces only `safety.zip`.
      stays:
        'Ein neues Backup ersetzt manche früheren, eine neue Wiederherstellung das letzte Sicherheits-Backup. Nach jeder Wiederherstellung bleiben aber die früheren selbst erstellten Backups auf diesem Gerät. Was Heimro nicht ersetzt, bleibt, bis es weiter oben auf dieser Seite gelöscht wird. Geht das bei einem Eintrag gerade nicht, steht es dort.',
      holdsDeleted:
        'Alles, was bleibt, kann Einträge, Fotos und Dokumente enthalten, die inzwischen endgültig gelöscht sind. Das gilt auch für ältere Backups an einem anderen Ort. Wird ein solches Backup wiederhergestellt, sind sie wieder in Heimro.',
      // `pending.zip`, and the short-lived copies in `backup-work/` and the cache. Never that a restore was
      // interrupted: this always stands here.
      notCounted:
        'Nicht mitgezählt: Bricht eine Wiederherstellung ab, kann ihr Sicherheits-Backup zusätzlich auf diesem Gerät liegen. Es lässt sich erst löschen, wenn Heimro die Wiederherstellung abgeschlossen oder rückgängig gemacht hat. Beim Erstellen und Teilen entstehen außerdem kurzzeitig weitere Kopien. Heimro löscht sie danach oder bei einem späteren Start.',
      // The copies of `home.db` in `snapshots/` (`SNAPSHOTS_KEPT`; more only after ADR-0057 §5). Only those
      // of `copiesBeforeRestore` can be deleted. One that is held back or unclear stays hidden (ADR-0061).
      updateCopies:
        'Auch nicht mitgezählt: Bei manchen Updates speichert Heimro vorsichtshalber alle Einträge ein weiteres Mal, mit Papierkorb, Änderungsverlauf und Kontaktdaten anderer Personen, aber ohne Fotos und Dokumente. Löschen lassen sich nur die, die Heimro als Kopien aus der Zeit vor einer Wiederherstellung erkennt: Sie stehen dann weiter oben auf dieser Seite. Manche erscheinen dort erst, wenn beiseitegelegte Daten gelöscht sind. Bei allen anderen geht das in Heimro nicht, auch nicht bei denen der heutigen Daten. Meist sind es höchstens drei. Ältere löscht Heimro selbst, wenn bei einem späteren Update eine neue dazukommt.',
      // The 30 days are a promise of the founder's support mailbox (ADR-0012 §11).
      // The second file holds nothing else and is offered with a working app (ADR-0061 §3).
      support:
        'Lässt sich kein Backup erstellen, bietet Heimro manchmal an, Daten für den Support zu teilen. Diese Datei enthält alles, was Heimro auf diesem Gerät von den Daten findet, auch Kontaktdaten anderer Personen, den Papierkorb, den Änderungsverlauf, ältere Daten und Reste endgültig gelöschter Einträge. Zeigt diese Seite Kopien aus der Zeit vor einer Wiederherstellung, lassen sich auch diese für den Support teilen, selbst wenn Heimro normal funktioniert. Die Datei dafür enthält nur solche Kopien, aber auch darin können Kontaktdaten anderer Personen, Papierkorb, Änderungsverlauf und endgültig gelöschte Einträge stehen. Beide Dateien sind nicht verschlüsselt: Wer sie hat, kann alles lesen. Heimro verschickt sie nie selbst: Sie müssen von Hand geteilt werden. Der Support löscht sie, sobald der Fall abgeschlossen ist, spätestens nach 30 Tagen.',
    },
    create: 'Backup erstellen',
    waiting:
      'Heimro beendet noch einen anderen Vorgang. Das Backup beginnt gleich danach. Diese Seite geöffnet lassen: Wer sie verlässt, bricht das Backup ab.',
    working:
      'Das Backup wird erstellt und geprüft. Das kann bei vielen Fotos einige Minuten dauern. Diese Seite so lange geöffnet lassen: Wer sie verlässt, bricht das Backup ab.',
    cancel: 'Abbrechen',
    cancelling: 'Das Backup wird abgebrochen …',
    cancelled: 'Backup abgebrochen. Es wurde kein neues Backup gespeichert.',
    created: {
      title: 'Backup erstellt und geprüft',
      takenAt: 'Backup vom {{date}}',
      size: 'Größe: {{megabytes}} MB',
      missingFiles_one:
        '{{count}} Foto oder Dokument fehlt auf diesem Gerät und ist deshalb nicht im Backup. Alles andere ist enthalten.',
      missingFiles_other:
        '{{count}} Fotos oder Dokumente fehlen auf diesem Gerät und sind deshalb nicht im Backup. Alles andere ist enthalten.',
      // After sharing: the target app may still be reading the file, which a new backup deletes.
      waitForArrival:
        'Erst ein neues Backup erstellen, wenn die Datei am Ziel angekommen ist. Ein neues Backup kann das zuletzt erstellte löschen, und die Übertragung könnte abbrechen.',
      // Previous backups with a `keep.mark` (ADR-0048 §5); `moment` is `backup.moment`.
      protected_one:
        'Das Backup vom {{moment}} bleibt auf diesem Gerät, weil es vielleicht fehlende Fotos oder Dokumente enthält. Heimro löscht es nicht von selbst.',
      protected_other:
        '{{count}} frühere Backups bleiben auf diesem Gerät, weil sie vielleicht fehlende Fotos oder Dokumente enthalten. Heimro löscht sie nicht von selbst. Das neueste davon ist vom {{moment}}.',
      // Previous backups nothing shows to be made from the current data (ADR-0054 §2). Never that
      // Heimro keeps them for good: one it could not mark may go once it can be checked. They can also
      // be from the same data, not fully synced (addendum of #438). The reason is worded as in `kept`.
      otherData_one:
        'Das Backup vom {{moment}} bleibt auf diesem Gerät, weil es vielleicht aus anderen Daten stammt oder Einträge enthält, die jetzt fehlen. Es belegt weiter Speicher.',
      otherData_other:
        '{{count}} frühere Backups bleiben auf diesem Gerät, weil sie vielleicht aus anderen Daten stammen oder Einträge enthalten, die jetzt fehlen. Sie belegen weiter Speicher. Das neueste davon ist vom {{moment}}.',
      // So the numbers of two of these messages are not added up.
      severalReasons:
        'Ein früheres Backup kann aus mehreren Gründen bleiben und ist dann hier mehrfach genannt.',
      share: 'Teilen',
      shareNew: 'Neues Backup teilen',
    },
    // Instead of `created.title` and its claims, if the end of the new file did not read back intact
    // (#665). Never "geprüft" or "vollständig" here, and no share button. No word about that either: the
    // list offers to share it if the file reads back intact later.
    damagedEnd: {
      title: 'Neues Backup vielleicht beschädigt',
      message:
        'Heimro konnte die Datei des neuen Backups nach dem Speichern nicht fehlerfrei lesen. Vielleicht lässt es sich nicht wiederherstellen. Die Daten in Heimro sind unverändert, und das neue Backup hat kein früheres ersetzt. Dieses Backup nicht als einzige Kopie nutzen.',
      // Not next to `unprotected.nextAll`, which asks for a restart before the next backup.
      next: 'Ein neues Backup erstellen. Kommt dieser Hinweis dann wieder, den Support kontaktieren.',
      // Only if the list below has an intact one: it can be the only reliable copy.
      earlierInList:
        'Frühere Backups stehen weiter unten auf dieser Seite und lassen sich dort teilen.',
    },
    // With the time, so two backups of the same day are not mixed up.
    moment: '{{date}}, {{time}} Uhr',
    // In place of `moment` after "vom" or "am", if the name of the folder is no date.
    momentUnknown: 'unbekannten Datum',
    sharePrevious: 'Backup vom {{moment}} teilen',
    // Below a new backup, next to the buttons that share previous ones.
    previous: {
      holdsDeleted:
        'Frühere Backups können Einträge enthalten, die inzwischen endgültig gelöscht sind.',
    },
    // The list of all manual backups and further copies on the device (#509, ADR-0034 §4).
    kept: {
      title: 'Backups auf diesem Gerät',
      reading: 'Heimro sucht nach Backups auf diesem Gerät …',
      none: 'Auf diesem Gerät liegt kein selbst erstelltes Backup.',
      intro:
        'Am besten jedes Backup teilen und an einem anderen Ort ablegen, zum Beispiel auf einem Computer. Die Backups können Einträge enthalten, die inzwischen endgültig gelöscht sind.',
      takenAt: 'Backup vom {{moment}}',
      takenAtUnknown: 'Backup, Datum unbekannt',
      sizeUnknown: 'Größe unbekannt',
      share: 'Teilen',
      // Only next to one without this mark. Never that it can surely be restored: the mark says how the
      // data was opened, not that the file was checked (ADR-0054, addendum of #402, remaining risk 5).
      fromNormalMode: 'Im normalen Betrieb von Heimro erstellt.',
      notReadable:
        'Heimro kann dieses Backup gerade nicht fehlerfrei lesen und bietet das Teilen deshalb nicht an. Diese Seite später erneut öffnen.',
      // Instead of it if the file was read and surely does not end intact. Never an advice to delete.
      notIntact:
        'Die Datei dieses Backups ist unvollständig oder beschädigt. Heimro kann sie nicht wiederherstellen und bietet das Teilen deshalb nicht an. Daran ändert sich auch später nichts. Vielleicht enthält sie trotzdem noch Daten. Werden sie gebraucht, den Support kontaktieren.',
      // Above "Löschen" of any backup, only if another file lies next to its ZIP that may be a finished
      // backup (#719).
      nextToPartial:
        'Daneben liegt noch eine Datei, die vielleicht ein vollständiges Backup ist. Heimro kann diese zweite Datei weder teilen noch wiederherstellen. Das Löschen entfernt beide Dateien.',
      // Below `notIntact`, only if the next backup may delete it (#716). Never an advice against a new
      // backup: after a damaged one, `damagedEnd.next` asks for exactly that.
      notIntactMayBeReplaced: 'Ein neues Backup kann diese Datei löschen.',
      // Why Heimro never deletes it by itself. Never that the origin is unknown: the data can be the
      // same, only not fully synced. Worded as in `created.protected` and `created.otherData`.
      reason: {
        missingFiles:
          'Bleibt auf diesem Gerät, weil es vielleicht fehlende Fotos oder Dokumente enthält. Heimro löscht es nicht von selbst.',
        otherData:
          'Bleibt auf diesem Gerät, weil es vielleicht aus anderen Daten stammt oder Einträge enthält, die jetzt fehlen. Heimro löscht es nicht von selbst.',
        both: 'Bleibt auf diesem Gerät, weil es vielleicht fehlende Fotos oder Dokumente enthält. Außerdem stammt es vielleicht aus anderen Daten oder enthält Einträge, die jetzt fehlen. Heimro löscht es nicht von selbst.',
      },
      // After sharing one that a new backup may delete while the target app still reads it.
      waitForArrival:
        'Erst ein neues Backup erstellen, wenn die geteilte Datei am Ziel angekommen ist. Ein neues Backup kann ein früheres löschen, und die Übertragung könnte abbrechen.',
      // Instead of it while the app knows of no share: one from before the page was opened may still run.
      waitForArrivalIfShared:
        'Falls ein Backup gerade erst geteilt wurde: Erst ein neues erstellen, wenn die Datei am Ziel angekommen ist. Ein neues Backup kann ein früheres löschen, und die Übertragung könnte abbrechen.',
      // Never an advice to delete: a short read error can show a real backup here.
      furtherCopies: {
        title: 'Weitere Kopien',
        intro:
          'Diese Kopien kann Heimro gerade nicht prüfen und deshalb nicht teilen. Vielleicht ist ein echtes Backup darunter. Diese Seite später erneut öffnen, vielleicht lassen sie sich dann lesen.',
        takenAt: 'Kopie vom {{moment}}',
        takenAtUnknown: 'Kopie, Datum unbekannt',
      },
      // One folder could not be read.
      mayHideCopies: {
        title: 'Vielleicht nicht alle Kopien sichtbar',
        message:
          'Vielleicht liegen auf diesem Gerät weitere Kopien, die Heimro gerade nicht lesen und deshalb hier nicht zeigen kann. An den Daten in Heimro ändert das nichts.',
      },
      // The folder of the backups as a whole could not be read. Never that there are none.
      unreadable: {
        title: 'Backups nicht gelesen',
        message:
          'Heimro konnte nicht lesen, welche Backups auf diesem Gerät liegen. An den Daten in Heimro ändert das nichts.',
      },
      retry: 'Erneut versuchen',
      // Below either one, and only after "Erneut versuchen" failed too (ADR-0034 §4).
      lastResort:
        'Diese Seite später noch einmal öffnen. Bleibt es dabei, lassen sich Kopien, die Heimro nicht zeigen kann, nur entfernen, indem Heimro deinstalliert wird. Das ist der letzte Ausweg: Dabei werden auch alle Daten in Heimro endgültig gelöscht. Vorher unbedingt ein Backup teilen und an einem anderen Ort ablegen. Lässt sich keines teilen, Heimro nicht deinstallieren und den Support kontaktieren.',
      // Instead of `lastResort` while the data is not open: the last copy may lie on the device, so no
      // text advises deleting the app then (ADR-0051 §5).
      laterOrSupport:
        'Diese Seite später noch einmal öffnen. Bleibt es dabei, den Support kontaktieren.',
    },
    // Deleting an entry of `kept` (#513, ADR-0034 §4). `name` is `kept.takenAt` or
    // `kept.furtherCopies.takenAt`. It can be the last copy of the data: never say it is safe to delete.
    delete: {
      action: 'Löschen',
      label: '{{name}} löschen',
      // While it waits for the data lock or deletes. The last sentences are the way out if it hangs.
      waiting:
        'Heimro löscht, sobald kein anderer Vorgang mehr läuft. Diese Seite so lange geöffnet lassen: Wer sie verlässt, bricht das Löschen ab. Dauert es länger als einige Minuten, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann diese Seite verlassen und Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und erneut löschen.',
      confirm: {
        backupTitle: 'Backup löschen?',
        furtherCopyTitle: 'Kopie löschen?',
        entry: '{{name}}. {{size}}.',
        furtherCopy:
          'Das ist eine Kopie persönlicher Daten, die Heimro hier nicht prüfen und nicht wiederherstellen kann. Vielleicht ist es ein echtes Backup.',
        dataNotOpen:
          'Achtung: Heimro hat die Daten gerade nicht geöffnet. Vielleicht ist das die letzte Kopie von allem, was in Heimro gespeichert war.',
        missingFiles: 'Achtung: Vielleicht ist das die letzte Kopie eines Fotos oder Dokuments.',
        otherData:
          'Achtung: Diese Kopie stammt vielleicht aus anderen Daten oder enthält Einträge, die jetzt fehlen. Vielleicht liegen diese Einträge, Fotos und Dokumente sonst nirgends.',
        // A backup without `normal-mode.mark` stays. Never that the chosen one can surely be restored.
        leavesOneWithoutMark:
          'Achtung: Von den Backups, die bleiben, lässt sich mit dieser Version von Heimro vielleicht nicht jedes wiederherstellen.',
        // Backups stay, but none that ends intact.
        leavesNoReadableBackup:
          'Achtung: Unter den Einträgen, die danach in der Liste bleiben, ist kein Backup, das Heimro gerade fehlerfrei lesen kann. Vielleicht lässt sich keiner davon wiederherstellen.',
        // A `*.partial` next to the ZIP of a backup or a further copy that may be a finished backup (#741).
        secondFile:
          'Achtung: Zu diesem Eintrag gehört eine zweite Datei, die vielleicht ein vollständiges Backup ist. Das Löschen entfernt beide Dateien. Die zweite kann Heimro weder teilen noch wiederherstellen. Wird sie noch gebraucht, abbrechen und den Support kontaktieren.',
        forGood:
          'Das Löschen lässt sich nicht rückgängig machen. Was nur darin gespeichert ist, geht endgültig verloren.',
        // For every backup that can be shared: the app cannot know whether another one still reads it.
        waitForArrival:
          'Falls dieses Backup gerade erst geteilt wurde: Erst löschen, wenn die Datei am Ziel angekommen ist, sonst könnte die Übertragung abbrechen.',
        shareFirst:
          'Soll etwas davon erhalten bleiben: abbrechen, das Backup teilen und an einem anderen Ort ablegen.',
        // Instead of it below `secondFile`.
        shareFirstWithoutSecondFile:
          'Soll etwas davon erhalten bleiben: abbrechen, das Backup teilen und an einem anderen Ort ablegen. Die zweite Datei ist dabei nicht enthalten.',
        backupsStay_one: '{{count}} weiteres Backup bleibt auf diesem Gerät.',
        backupsStay_other: '{{count}} weitere Backups bleiben auf diesem Gerät.',
        copiesStay_one:
          '{{count}} weitere Kopie, die Heimro nicht prüfen kann, bleibt auf diesem Gerät.',
        copiesStay_other:
          '{{count}} weitere Kopien, die Heimro nicht prüfen kann, bleiben auf diesem Gerät.',
        hiddenMayStay: 'Vielleicht liegen dort noch mehr, die Heimro gerade nicht zeigen kann.',
        noneStays: 'Danach zeigt diese Liste kein Backup und keine Kopie mehr.',
        // `safety.zip`, `kept-<ms>.zip`, `data.damaged-<ms>/` and `copiesBeforeRestore`.
        notCounted:
          'Sicherheits-Backups, beiseitegelegte Daten und Kopien aus der Zeit vor einer Wiederherstellung sind nicht mitgezählt.',
        holdsDeleted:
          'Alles, was bleibt, kann Einträge enthalten, die inzwischen endgültig gelöscht sind.',
      },
      deleted: '{{name}} ist gelöscht.',
      leavesEntries:
        'In dem Ordner liegt noch etwas, das nicht von Heimro stammt. Heimro lässt es dort liegen. Ein Backup von Heimro ist nicht mehr darin.',
      // Also if nothing could be deleted at all, so never how much is left.
      failed: {
        title: 'Löschen nicht gelungen',
        message:
          'Heimro konnte das nicht vollständig löschen: {{name}}. Vielleicht liegt es noch ganz oder in Teilen auf diesem Gerät.',
        notListed:
          'In der Liste steht es jetzt nicht mehr. Reste, die sich nicht wiederherstellen lassen, versucht Heimro bei einem späteren Start zu löschen.',
      },
      // Only while the data is open, and only after a second try failed (ADR-0034 §4, ADR-0051 §5).
      lastResort:
        'Diese Seite später noch einmal öffnen und erneut löschen. Bleibt es dabei, lässt es sich nur entfernen, indem Heimro deinstalliert wird. Das ist der letzte Ausweg: Dabei werden auch alle Daten in Heimro und alle Backups auf diesem Gerät endgültig gelöscht. Vorher unbedingt ein neues Backup teilen und an einem anderen Ort ablegen, ebenso jedes andere Backup, das erhalten bleiben soll. Gelingt das nicht, Heimro nicht deinstallieren und den Support kontaktieren.',
      nothing: {
        title: 'Nichts gelöscht',
        reload:
          'Was in der Nachfrage stand, stimmt nicht mehr, oder Heimro konnte vor dem Löschen nicht sicher prüfen, was dort liegt. Heimro liest die Liste deshalb neu. Steht der Eintrag dort noch, ihn noch einmal ansehen und erst dann löschen.',
        cancelled:
          'Diese Seite wurde verlassen, bevor das Löschen begonnen hat. Zum Löschen noch einmal auf „Löschen“ tippen.',
        restartRequired:
          'Vielleicht ist eine Wiederherstellung noch nicht abgeschlossen. Dann kann jede Kopie die letzte sein, deshalb löscht Heimro gerade nichts. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen. Kommt dieser Hinweis dann wieder, den Support kontaktieren. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
        checkStuck:
          'Ein Backup oder eine Wiederherstellung reagiert nicht mehr. Bis zum Neustart kann Heimro deshalb nichts löschen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und erneut löschen. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
      },
    },
    // In the message about a backup or a restore that failed for too little storage (#291, ADR-0034 §4):
    // one backup to delete, above its warnings from `delete.confirm` and `safety.delete`. `name` is that of
    // the list. Never that one can surely be restored: nothing on the device shows that (ADR-0054, addendum
    // of #402, remaining risk 5).
    offer: {
      proposal: 'Vorschlag zum Löschen, falls es nicht mehr gebraucht wird: {{name}}. {{size}}.',
      notIntact:
        'Die Datei dieses Backups ist unvollständig oder beschädigt. Heimro kann sie nicht wiederherstellen.',
      // `moment` is the proposed one, `other` the one that stays.
      leavesOneFromNormalMode:
        'Das Backup vom {{other}} bleibt. Es wurde im normalen Betrieb von Heimro erstellt, das Backup vom {{moment}} nicht. Ob sich eines davon wirklich wiederherstellen lässt, zeigt sich erst beim Wiederherstellen.',
      // Below `delete.confirm.leavesOneWithoutMark`, which has the warning.
      leavesOneWithoutMark:
        'Das Backup vom {{other}} bleibt. Es wurde nicht im normalen Betrieb von Heimro erstellt, das Backup vom {{moment}} dagegen schon.',
      next: 'Anderes Backup vorschlagen',
      tryAgain: 'Jetzt erneut versuchen.',
    },
    // Instead of the buttons above and below, after a start that failed (ADR-0051).
    noneFound: 'Heimro hat auf diesem Gerät kein Backup gefunden, das sich teilen lässt.',
    // With the backups offered after a failed repair: entries made after a restore or its undo can be
    // in no backup (ADR-0056). Never that the support data has everything.
    mayLackNewest:
      'Den Backups auf dieser Seite können die neuesten Einträge fehlen. Die Daten für den Support können sie enthalten, aber auch dort kann etwas fehlen. Die Daten für den Support sind kein Backup.',
    // The backups a restore makes of the data before it, shared only as a one-time copy (ADR-0044).
    safety: {
      // The copies' file names, without `.zip`; the second is for an interrupted restore, the third
      // for a backup that was set aside (`kept-<ms>.zip`, ADR-0055 §4). Renaming one: append the new name to `SHARED_BACKUP_BASE_NAMES` in
      // `services/backup/safety-backup-copy.ts` and never remove the old one, or copies written
      // under it stay in the cache. Plain ASCII.
      fileName: 'Heimro-Sicherheits-Backup',
      pendingFileName: 'Heimro-Sicherheits-Backup-unterbrochene-Wiederherstellung',
      keptFileName: 'Heimro-Sicherheits-Backup-beiseitegelegt',
      // No start is promised for the deletion: a start can skip its clean-up (ADR-0025 §5).
      intro:
        'Vor dem Wiederherstellen legt Heimro ein Sicherheits-Backup der bisherigen Daten an. Es kann Einträge enthalten, die inzwischen endgültig gelöscht sind. Heimro teilt davon eine Kopie und löscht sie vom Gerät, sobald diese Seite verlassen wird. Klappt das nicht, versucht Heimro es bei einem späteren Start noch einmal. Das Sicherheits-Backup selbst bleibt auf dem Gerät.',
      share: 'Sicherheits-Backup teilen',
      sharePending: 'Sicherheits-Backup der unterbrochenen Wiederherstellung teilen',
      // `moment` is `backup.moment`: when it was set aside, never the date of what it holds.
      shareKept: 'Sicherheits-Backup teilen, beiseitegelegt am {{moment}}',
      // For several that were set aside in the same minute.
      shareKeptNumbered: 'Sicherheits-Backup Nr. {{number}} teilen, beiseitegelegt am {{moment}}',
      // The same two if the clock was wrong then, so that the name gives an impossible date.
      shareKeptUnknown: 'Sicherheits-Backup teilen, beiseitegelegt, Zeitpunkt unbekannt',
      shareKeptUnknownNumbered:
        'Sicherheits-Backup Nr. {{number}} teilen, beiseitegelegt, Zeitpunkt unbekannt',
      keptDate:
        'Manche Sicherheits-Backups hat Heimro beiseitegelegt, statt sie zu löschen. Bei ihnen steht, wann das war. Das ist nicht der Zeitpunkt, von dem die Daten darin sind: Sie können älter sein.',
      copying:
        'Eine Kopie des Sicherheits-Backups wird erstellt und geprüft. Das kann bei vielen Fotos einige Minuten dauern. Diese Seite geöffnet lassen: Wer sie verlässt, bricht das Teilen ab.',
      // After sharing: the target app may still be reading the copy.
      shared:
        'Heimro löscht die Kopie des Sicherheits-Backups, sobald diese Seite verlassen oder ein Sicherheits-Backup erneut geteilt wird. Damit warten, bis die Datei am Ziel angekommen ist.',
      // Below a backup that failed for too little storage while the copy is still there.
      takesStorage:
        'Auch die Kopie des Sicherheits-Backups belegt noch Speicher. Heimro löscht sie, wenn diese Seite verlassen wird. Wurde sie geteilt, damit warten, bis sie am Ziel angekommen ist. Danach hierher zurückkehren und das Backup erneut erstellen.',
      // Also shown after a failed repair, so never that the data is "unchanged" (#442).
      failed: {
        title: 'Sicherheits-Backup nicht geteilt',
        storageFull:
          'Auf dem Gerät ist zu wenig Speicher frei. Für die Kopie müssen mindestens {{megabytes}} MB frei sein. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut teilen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
        error:
          'Heimro konnte das Sicherheits-Backup nicht lesen oder keine vollständige Kopie davon erstellen. Heimro hat dabei weder das Sicherheits-Backup noch die Daten verändert. Erneut teilen. Klappt es wieder nicht, den Support kontaktieren.',
        notShared:
          'Heimro konnte das Teilen nicht öffnen oder die Kopie nicht lesen. Heimro hat dabei weder das Sicherheits-Backup noch die Daten verändert. Erneut teilen. Klappt es wieder nicht, den Support kontaktieren.',
        // Another ZIP has its name now, or it cannot be read any more (#514).
        notAsShown:
          'Dort liegt inzwischen vielleicht ein anderes Sicherheits-Backup als das angezeigte. Heimro hat deshalb nichts geteilt und nichts verändert. Das Datum noch einmal ansehen und dann erneut teilen.',
      },
      // The list of `safety.zip` and every `kept-<ms>.zip` (#514, ADR-0055 §4). Never the one of an
      // interrupted restore: it can be the only copy of the data.
      list: {
        title: 'Sicherheits-Backups',
        // The name of an entry; `backup.delete.label` and `shareLabel` follow it with a verb.
        takenAt: 'Sicherheits-Backup vom {{moment}}',
        dateUnknown: 'Sicherheits-Backup, Datum unbekannt',
        setAsideAt: 'Sicherheits-Backup, beiseitegelegt am {{moment}}',
        // Also if the clock was wrong then, so that the name gives an impossible date.
        setAsideUnknown: 'Sicherheits-Backup, beiseitegelegt, Zeitpunkt unbekannt',
        // For several with the same name.
        numbered: '{{name}} (Nr. {{number}})',
        shareLabel: '{{name}} teilen',
        readAgainLabel: '{{name}} erneut lesen',
        // Below `setAsideAt`.
        setAsideNote:
          'Das ist der Zeitpunkt, zu dem Heimro es beiseitegelegt hat, statt es zu löschen. Die Daten darin können älter sein.',
        // It can be read, but its end is missing.
        unusable:
          'Dieses Sicherheits-Backup ist nicht vollständig gespeichert. Es lässt sich nicht mehr verwenden.',
        // Never "beschädigt": it can be a read error that passes.
        notReadable:
          'Heimro kann dieses Sicherheits-Backup gerade nicht lesen. Es kann trotzdem vollständig sein. Vor dem Löschen erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
        // Instead of the share buttons while an operation hangs (`backup.unavailable.checkStuck`).
        checkStuck:
          'Ein Backup oder eine Wiederherstellung reagiert nicht mehr. Bis zum Neustart kann Heimro deshalb kein Sicherheits-Backup teilen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und erneut teilen. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
        // Never that there are none.
        unreadable: {
          title: 'Sicherheits-Backups nicht gelesen',
          message:
            'Heimro konnte nicht lesen, welche Sicherheits-Backups auf diesem Gerät liegen. Vielleicht liegen dort welche. Heimro hat dabei nichts verändert.',
        },
      },
      // Deleting an entry of `list`, next to the texts of `backup.delete`. It can be the only copy of the
      // data: never say it is safe to delete.
      delete: {
        title: 'Sicherheits-Backup löschen?',
        content:
          'Achtung: Darin sind die Daten, die vor einer Wiederherstellung in Heimro waren. Vielleicht liegen sie sonst nirgends, und das ist die einzige Kopie.',
        notReadable:
          'Heimro kann dieses Sicherheits-Backup gerade nicht lesen und weiß deshalb nicht sicher, welches es ist. Es kann trotzdem vollständig sein. Besser abbrechen und zuerst „Erneut versuchen“ antippen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
        leavesNoReadableBackup:
          'Achtung: Unter dem, was danach auf diesem Gerät bleibt, ist kein Backup, das Heimro gerade fehlerfrei lesen kann. Vielleicht lässt sich nichts davon wiederherstellen.',
        safetyStay_one: '{{count}} weiteres Sicherheits-Backup bleibt auf diesem Gerät.',
        safetyStay_other: '{{count}} weitere Sicherheits-Backups bleiben auf diesem Gerät.',
        manualStay_one: '{{count}} selbst erstelltes Backup bleibt auf diesem Gerät.',
        manualStay_other: '{{count}} selbst erstellte Backups bleiben auf diesem Gerät.',
        hiddenMayStay:
          'Vielleicht liegen auf diesem Gerät noch mehr, die Heimro gerade nicht zeigen kann.',
        noneStays: 'Danach stehen in den Listen der Backups auf dieser Seite keine Einträge mehr.',
        // `pending.zip`, `data.damaged-<ms>/` and `copiesBeforeRestore`.
        notCounted:
          'Beiseitegelegte Daten, Kopien aus der Zeit vor einer Wiederherstellung und das Sicherheits-Backup einer unterbrochenen Wiederherstellung sind nicht mitgezählt.',
        // The question of its own for one that cannot be read, after `title`.
        unreadable: {
          title: 'Nicht lesbares Sicherheits-Backup löschen?',
          unknown:
            'Achtung: Heimro kann diese Datei gerade nicht lesen und weiß deshalb nicht, welches Sicherheits-Backup es ist. Es kann trotzdem vollständig und die einzige Kopie der Daten sein.',
          readFirst:
            'Vor dem Löschen abbrechen und „Erneut versuchen“ antippen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und noch einmal nachsehen.',
          action: 'Trotzdem löschen',
        },
        // Also if the app could not even look at it: never that a delete was tried.
        failed:
          'Heimro konnte das nicht löschen oder nicht feststellen, ob es gelöscht ist: {{name}}. Vielleicht liegt es noch auf diesem Gerät.',
        notListed: 'In der Liste steht es jetzt nicht mehr.',
      },
    },
    // The data folders set aside: every `data.damaged-*`, and a rest of a restore under its first name
    // (#515, ADR-0029, ADR-0055 §4). Never a folder name or "beschädigt". Other texts send the user to "die
    // älteren Daten auf dem Backup-Bildschirm", so the title and the names have those words, but never claim
    // that the data is always older: a restore that was undone leaves newer entries there.
    folders: {
      title: 'Ältere und andere beiseitegelegte Daten',
      intro:
        'Bei einer Wiederherstellung oder nach einer Unterbrechung legt Heimro Daten beiseite, statt sie zu löschen. Jeder Eintrag hier kann die einzige Kopie der Daten sein. Diese Version von Heimro kann sie nicht öffnen. Sie belegen Speicher, bis sie hier gelöscht werden.',
      // The time in the name of the folder; also in the question. Never the age of the data.
      dateNote:
        'Der Zeitpunkt sagt, wann Heimro die Daten beiseitegelegt oder die Wiederherstellung dazu begonnen hat. Das ist nicht der Zeitpunkt, von dem die Daten darin sind.',
      // The name of an entry; `backup.delete.label` follows it with a verb.
      name: {
        setAside: 'Ältere oder andere Daten, beiseitegelegt am {{moment}}',
        setAsideUnknown: 'Ältere oder andere Daten, beiseitegelegt, Zeitpunkt unbekannt',
        // `-unused`: never "ältere Daten".
        unused:
          'Unbenutztes Backup aus einer unterbrochenen Wiederherstellung, beiseitegelegt am {{moment}}',
        unusedUnknown:
          'Unbenutztes Backup aus einer unterbrochenen Wiederherstellung, Zeitpunkt unbekannt',
        // Under its first name, so without a date.
        stuck: 'Ältere oder andere Daten, noch nicht beiseitegelegt',
      },
      // A part of it could not be read.
      sizeAtLeast: 'Größe: mindestens {{megabytes}} MB',
      // Next to every entry but an unused backup, in every state of the app: it replaces a message that is
      // not stored (#488).
      newerEntriesNote:
        'Darin können neuere Einträge stehen, die in Heimro fehlen. Fehlt etwas, diese Daten nicht löschen und den Support kontaktieren.',
      unusedNote:
        'Diese Daten stammen aus dem Backup, das damals wiederhergestellt werden sollte. Heimro hat sie nie benutzt.',
      stuckNote:
        'Heimro konnte diese Daten noch nicht beiseitelegen und versucht es beim nächsten Start noch einmal. Bis dahin lassen sie sich hier nicht löschen.',
      // Never that there are none.
      unreadable: {
        title: 'Beiseitegelegte Daten nicht gelesen',
        message:
          'Heimro konnte nicht lesen, ob auf diesem Gerät beiseitegelegte Daten liegen. Vielleicht liegen dort welche. Heimro hat dabei nichts verändert.',
      },
      // Next to the texts of `backup.delete`. Never say that it is safe to delete.
      delete: {
        dataTitle: 'Beiseitegelegte Daten löschen?',
        unusedTitle: 'Unbenutztes Backup löschen?',
        newerEntries:
          'Achtung: Darin können neuere Einträge stehen, die in Heimro fehlen. Fehlt etwas, abbrechen und den Support kontaktieren.',
        // `safety.zip` is not synced (ADR-0055, remaining risk 6).
        onlyCopy:
          'Achtung: Vielleicht ist das die einzige Kopie dieser Daten. Direkt nach einer Wiederherstellung ist das Sicherheits-Backup vielleicht noch nicht dauerhaft gespeichert.',
        dataStay_one:
          '{{count}} weiterer Eintrag mit beiseitegelegten Daten bleibt auf diesem Gerät.',
        dataStay_other:
          '{{count}} weitere Einträge mit beiseitegelegten Daten bleiben auf diesem Gerät.',
        unusedStay_one:
          '{{count}} unbenutztes Backup aus einer unterbrochenen Wiederherstellung bleibt auf diesem Gerät.',
        unusedStay_other:
          '{{count}} unbenutzte Backups aus unterbrochenen Wiederherstellungen bleiben auf diesem Gerät.',
        mayDiffer: 'Ob darin dieselben Daten stehen, kann Heimro nicht sagen.',
        noneStays:
          'Danach stehen in den Listen der Backups und der beiseitegelegten Daten auf dieser Seite keine Einträge mehr.',
        // `pending.zip` and `copiesBeforeRestore`: some of those can appear only after this delete.
        notCounted:
          'Kopien aus der Zeit vor einer Wiederherstellung und das Sicherheits-Backup einer unterbrochenen Wiederherstellung sind nicht mitgezählt.',
        // The question of its own if no data of the app can be seen. It can also be a passing read error.
        withoutData: {
          title: 'Vielleicht die letzte Kopie löschen?',
          message:
            'Achtung: Heimro findet auf diesem Gerät gerade keine eigenen Daten. Vielleicht ist das hier alles, was davon noch da ist. Besser abbrechen und zuerst den Support kontaktieren.',
          action: 'Trotzdem löschen',
        },
        leavesEntries:
          'Heimro hat alles gelöscht, was es darin löschen kann: {{name}}. Übrig ist nur etwas, das nicht von Heimro stammt. Heimro lässt es dort liegen. Der Eintrag bleibt deshalb in der Liste, auch nach erneutem Löschen.',
        notRecognisable:
          'Heimro konnte diese Daten nicht vollständig lesen und deshalb nicht sicher erkennen, ob es die ausgewählten sind. Erneutes Löschen hilft nur, wenn sie sich wieder lesen lassen. Dafür kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen. Bleibt es dabei, den Support kontaktieren.',
        // The document directory could not be listed, or the delete could not start.
        notChecked:
          'Heimro konnte vor dem Löschen nicht nachsehen, was auf diesem Gerät liegt. Später erneut löschen. Bleibt es dabei, den Support kontaktieren.',
      },
    },
    // The copies from before a restore (#735, #736, ADR-0061), made before an update. They can be all that is left
    // of that data: never say that it is safe to delete. The date is what the clock said then.
    copiesBeforeRestore: {
      title: 'Kopien aus der Zeit vor einer Wiederherstellung',
      intro:
        'Vor manchen Updates speichert Heimro vorsichtshalber eine Kopie aller Einträge. Diese hier stammen aus der Zeit vor einer Wiederherstellung. Sie enthalten auch Papierkorb, Änderungsverlauf und Kontaktdaten anderer Personen, aber keine Fotos und keine Dokumente. Sie sind nicht verschlüsselt und können Einträge enthalten, die inzwischen endgültig gelöscht sind.',
      // The app can delete them by itself as well (ADR-0061, limit 4).
      lastCopy:
        'Vielleicht sind sie der letzte Rest dieser Daten. Heimro kann sie nicht wiederherstellen. Fehlt in Heimro etwas, sie nicht löschen, sondern bald für den Support teilen und ihn kontaktieren: Bei einem späteren Update kann Heimro sie von selbst löschen.',
      takenAt: 'Kopie vom {{moment}}',
      // The question after it is `supportData.confirm.messageCopies`, never another one of `supportData`.
      share: {
        action_one: 'Kopie für den Support teilen',
        action_other: 'Alle {{count}} Kopien für den Support teilen',
        label_one: 'Kopie für den Support teilen, aus der Zeit vor einer Wiederherstellung',
        label_other:
          'Alle {{count}} Kopien für den Support teilen, aus der Zeit vor einer Wiederherstellung',
      },
      // Never that there are none.
      unreadable: {
        title: 'Kopien nicht gelesen',
        message:
          'Heimro konnte nicht lesen, ob auf diesem Gerät Kopien aus der Zeit vor einer Wiederherstellung liegen. Vielleicht liegen dort welche. Heimro hat dabei nichts verändert.',
      },
      // Next to the texts of `backup.delete`. One delete for all copies of the list.
      delete: {
        action_one: 'Kopie löschen',
        action_other: 'Alle {{count}} Kopien löschen',
        label_one: 'Kopie löschen, aus der Zeit vor einer Wiederherstellung',
        label_other: 'Alle {{count}} Kopien löschen, aus der Zeit vor einer Wiederherstellung',
        // Not `title`: the key of a screen's title takes no `count`.
        question_one: 'Kopie aus der Zeit vor einer Wiederherstellung löschen?',
        question_other: 'Alle {{count}} Kopien aus der Zeit vor einer Wiederherstellung löschen?',
        lastCopy:
          'Achtung: Vielleicht ist das die letzte Kopie dieser Daten, und sie liegen sonst nirgends. Fehlt in Heimro etwas, abbrechen, sie zuerst für den Support teilen und ihn kontaktieren.',
        others:
          'Backups, beiseitegelegte Daten und Kopien, die nicht in dieser Liste stehen, löscht Heimro dabei nicht. Auch sie können Einträge enthalten, die inzwischen endgültig gelöscht sind.',
        deleted_one: 'Die Kopie aus der Nachfrage ist gelöscht.',
        deleted_other: 'Alle {{count}} Kopien aus der Nachfrage sind gelöscht.',
        // After `deleted` or `failed`, unless the file written before the delete is gone (#748).
        inSupportFile:
          'Die Datei für den Support liegt vielleicht noch auf diesem Gerät und enthält dann weiterhin Kopien aus der Zeit vor einer Wiederherstellung. Heimro löscht sie, sobald diese Seite verlassen wird. Klappt das nicht, versucht Heimro es bei einem späteren Start noch einmal.',
        // Some can be gone, or all without the app being able to tell.
        failed:
          'Heimro konnte nicht alles löschen oder nicht feststellen, ob alles gelöscht ist. Ein Teil der Kopien kann schon endgültig gelöscht sein, andere liegen vielleicht noch auf diesem Gerät.',
        stillListed: 'Was in der Liste steht, ist noch nicht gelöscht.',
        notListed: 'In der Liste steht jetzt keine Kopie mehr.',
        reload:
          'Was in der Nachfrage stand, stimmt nicht mehr, oder Heimro konnte vor dem Löschen nicht sicher prüfen, was dort liegt. Heimro liest die Liste deshalb neu. Stehen dort noch Kopien, sie noch einmal ansehen und erst dann löschen.',
        // Without the name of the button, which depends on how many there are.
        cancelled:
          'Diese Seite wurde verlassen, bevor das Löschen begonnen hat. Zum Löschen den Knopf dafür unter der Liste noch einmal antippen.',
        // The time of change of a file is not known.
        notRecognisable:
          'Heimro konnte nicht bei jeder Kopie feststellen, wann sie zuletzt geändert wurde, und deshalb nicht sicher erkennen, ob es noch die angezeigten sind. Erneutes Löschen hilft nur, wenn sich das wieder feststellen lässt. Dafür kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen. Bleibt es dabei, den Support kontaktieren.',
      },
    },
    // Next to a finished backup: previous ones it could not check or protect (ADR-0054, addendum
    // point 4). Never that Heimro keeps them for good: a later backup may replace them.
    unprotected: {
      message_one:
        'Heimro konnte das frühere Backup vom {{moment}} nicht prüfen oder nicht als geschützt kennzeichnen. Das neue Backup hat es deshalb nicht ersetzt, und es belegt weiter Speicher.',
      message_other:
        '{{count}} frühere Backups konnte Heimro nicht prüfen oder nicht als geschützt kennzeichnen. Das neue Backup hat sie deshalb nicht ersetzt, und sie belegen weiter Speicher. Das neueste davon ist vom {{moment}}.',
      all: 'Heimro konnte nicht prüfen, welche früheren Backups auf diesem Gerät liegen. Das neue Backup hat deshalb keines ersetzt. Liegen dort welche, belegen sie weiter Speicher.',
      // The full sync before a backup ends was not possible (ADR-0054, addenda of #425 and #438).
      notSynced:
        'Heimro konnte nicht sicherstellen, dass die neuesten Einträge dauerhaft auf diesem Gerät gespeichert sind. Das neue Backup enthält sie. Es hat vorsichtshalber aber kein früheres ersetzt, und auch spätere Backups ersetzen es nicht. Es belegt deshalb weiter Speicher. Liegen auf diesem Gerät frühere Backups, belegen auch sie weiter Speicher.',
      // The same below `damagedEnd.message`: nothing about what the new backup contains. "vielleicht",
      // since a later backup does replace it if its ZIP is surely cut short.
      notSyncedDamagedEnd:
        'Heimro konnte auch nicht sicherstellen, dass die neuesten Einträge dauerhaft auf diesem Gerät gespeichert sind. Das neue Backup belegt weiter Speicher, und vielleicht ersetzen es auch spätere Backups nicht. Liegen auf diesem Gerät frühere Backups, belegen auch sie weiter Speicher.',
      next: 'Das nächste Backup prüft die früheren erneut. Kommt dieser Hinweis dann wieder, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und noch ein Backup erstellen. Hilft auch das nicht, den Support kontaktieren.',
      // Above `nextAll`, since the restart leaves the page that shares the new backup.
      newIsComplete:
        'Das gerade erstellte Backup ist vollständig. Es jetzt teilen und an einem anderen Ort ablegen, bevor Heimro geschlossen wird.',
      // The same if photos or documents are missing (`created.missingFiles`).
      newLacksMissingFiles:
        'Das gerade erstellte Backup enthält alles außer den fehlenden Fotos oder Dokumenten. Es jetzt teilen und an einem anderen Ort ablegen, bevor Heimro geschlossen wird.',
      // Instead of `next` below `all` and `notSynced`: while that lasts, each backup adds a full copy.
      nextAll:
        'Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und höchstens ein weiteres Backup erstellen. Kommt dieser Hinweis dann wieder, den Support kontaktieren und bis dahin kein Backup mehr erstellen: Jedes weitere belegt zusätzlich Speicher.',
      // After sharing one of them, instead of `created.waitForArrival`.
      waitForArrival:
        'Erst noch ein Backup erstellen, wenn die Datei am Ziel angekommen ist. Ein weiteres Backup kann auch das geteilte löschen, und die Übertragung könnte abbrechen.',
    },
    // The title of Android's share dialog.
    shareDialogTitle: 'Backup teilen',
    shareFailed: {
      title: 'Backup nicht geteilt',
      message:
        'Heimro konnte das Teilen nicht öffnen oder die Backup-Datei nicht lesen. Die Daten in Heimro sind unverändert. Erneut teilen. Klappt es wieder nicht, ein neues Backup erstellen.',
      // The same next to a protected backup, where "die Backup-Datei" could mean either one.
      new: 'Heimro konnte das Teilen nicht öffnen oder das neue Backup nicht lesen. Die Daten in Heimro sind unverändert. Erneut teilen. Klappt es wieder nicht, noch ein Backup erstellen.',
      previous:
        'Heimro konnte das Teilen nicht öffnen oder das Backup vom {{moment}} nicht lesen. Die Daten in Heimro sind unverändert. Erneut teilen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und das Backup erneut erstellen.',
      // Above the message of a failed backup, which says what to do if it fails again.
      previousAfterFailure:
        'Heimro konnte das Teilen nicht öffnen oder das Backup vom {{moment}} nicht lesen. Erneut teilen.',
      retry: 'Erneut teilen',
    },
    // No backup can be made now (`NoBackupReason`).
    unavailable: {
      title: 'Backup gerade nicht möglich',
      storageFull:
        'Auf dem Gerät ist zu wenig Speicher frei, deshalb konnte Heimro die Daten nicht öffnen und auch kein Backup erstellen. Die Daten sind sicher. Nicht mehr benötigte Dateien oder Apps löschen, dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      // A failed rollback, also in the middle of a session (`safeMode.message.restartRequired`).
      restartRequired:
        'Beim Zugriff auf die Daten ist ein Fehler aufgetreten, und Heimro konnte den Vorgang nicht sauber abbrechen. Die Daten sind sicher. Bis zum Neustart lässt sich kein Backup erstellen, damit nichts Halbfertiges hineingerät. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und das Backup erneut erstellen.',
      // Never "unchanged": a repair may have finished a restore just before (#305).
      notOpened:
        'Heimro konnte die Daten beim Start nicht öffnen und deshalb auch kein Backup erstellen. Heimro hat die Daten nicht gelöscht, sie liegen weiter auf diesem Gerät. Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Klappt es wieder nicht, den Support kontaktieren. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
      // Never "unchanged": a restore can hang after the data was exchanged as well (#503).
      checkStuck:
        'Ein Backup oder eine Wiederherstellung reagiert nicht mehr. Bis zum Neustart lässt sich deshalb kein Backup erstellen. Auch Sicherheits-Backups und Daten für den Support lassen sich bis dahin nicht teilen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen. War es eine Wiederherstellung, stellt Heimro dabei fest, welche Daten gelten. Danach das Backup erneut erstellen oder teilen. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
    },
    contactSupport: 'Support kontaktieren',
    manageStorage: 'Speicher verwalten',
    storageSettingsFailed: {
      title: 'Einstellungen nicht geöffnet',
      message:
        'Heimro konnte die Speicher-Einstellungen nicht öffnen. Die Einstellungen des Geräts öffnen, dort nach „Speicher“ suchen und Platz schaffen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      close: 'Schließen',
    },
  },
  // The screens below Home that a route opens with an ID (`room/[roomId]`, `wall/[wallId]`, the
  // floor of `room/new` and `floor/rename`, the room of `room/rename` and `wall/new`, the property
  // of `property/edit`, `floor/new` and `floor/edit`).
  routeEntity: {
    property: {
      notFoundTitle: 'Zuhause nicht gefunden',
      notFound:
        'Dieses Zuhause gibt es nicht mehr, zum Beispiel weil es gelöscht wurde. Zu „Home“ wechseln und dort neu beginnen.',
    },
    floor: {
      notFoundTitle: 'Geschoss nicht gefunden',
      notFound:
        'Dieses Geschoss gibt es nicht mehr, zum Beispiel weil es gelöscht wurde. Zu „Home“ wechseln und das Geschoss dort auswählen.',
    },
    room: {
      title: 'Raum',
      rename: 'Umbenennen',
      notFoundTitle: 'Raum nicht gefunden',
      notFound:
        'Diesen Raum gibt es nicht mehr, zum Beispiel weil er gelöscht wurde. Zu „Home“ wechseln und den Raum dort auswählen.',
    },
    wall: {
      title: 'Wand',
      notFoundTitle: 'Wand nicht gefunden',
      notFound:
        'Diese Wand gibt es nicht mehr, zum Beispiel weil sie gelöscht wurde. Zu „Home“ wechseln und die Wand dort auswählen.',
    },
    photo: {
      notFoundTitle: 'Foto nicht gefunden',
      notFound:
        'Dieses Foto gibt es nicht mehr, zum Beispiel weil es gelöscht wurde. Zu „Home“ wechseln und das Foto über seine Wand öffnen.',
    },
    contact: {
      notFoundTitle: 'Kontakt nicht gefunden',
      notFound:
        'Diesen Kontakt gibt es nicht mehr, zum Beispiel weil er gelöscht wurde. Zurück zur Liste gehen und einen anderen auswählen.',
    },
    device: {
      notFoundTitle: 'Gerät nicht gefunden',
      notFound:
        'Dieses Gerät gibt es nicht mehr, zum Beispiel weil es gelöscht wurde. Zurück zur Liste gehen und ein anderes auswählen.',
    },
    document: {
      notFoundTitle: 'Dokument nicht gefunden',
      notFound:
        'Dieses Dokument gibt es nicht mehr, zum Beispiel weil es gelöscht wurde. Zurück zur Liste gehen und ein anderes auswählen.',
    },
    dataUnavailableTitle: 'Daten nicht geladen',
    dataUnavailable:
      'Heimro konnte die Daten beim Start nicht öffnen und zeigt deshalb nichts an. Heimro hat die Daten nicht gelöscht. Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen.',
    toHome: 'Zu Home',
    // In place of `toHome` for a contact, device or document, whose list is on the Documents tab.
    toDocuments: 'Zurück zur Liste',
  },
  supportData: {
    // The file name of the support data ZIP, without `.zip`. It says that the file is no backup
    // (ADR-0012 §6). Renaming it: append the new name to `SUPPORT_FILE_BASE_NAMES` in
    // `services/backup/support-data.ts` and never remove the old one, or the start stops deleting
    // support data written under it. Plain ASCII, and never a name a backup could have.
    fileName: 'Heimro-Supportdaten-kein-Backup',
    intro:
      'Klappt kein Backup, lassen sich alle Daten als Datei für den Support teilen. Diese Datei ist kein Backup.',
    // The same after a start that found the data folder in an unexpected state (ADR-0051).
    introStartFailed:
      'Was Heimro auf diesem Gerät von den Daten noch findet, lässt sich als Datei für den Support teilen, auch ältere Kopien davon. Diese Datei ist kein Backup.',
    share: 'Daten für den Support teilen',
    // What the file is, before it is written (ADR-0012 §6). No start is promised for the deletion: a
    // start can skip its clean-up (ADR-0025 §5).
    confirm: {
      title: 'Daten für den Support teilen?',
      message:
        'Die Datei ist kein Backup und lässt sich nicht wiederherstellen. Sie ist nicht verschlüsselt und enthält alles aus Heimro: alle Fotos und Dokumente, alle Einträge mit Papierkorb und Verlauf, ältere Datenbestände auf diesem Gerät und Reste endgültig gelöschter Einträge. Wer die Datei hat, kann alles lesen. Heimro löscht sie vom Gerät, sobald diese Seite verlassen wird. Klappt das nicht, versucht Heimro es bei einem späteren Start noch einmal.',
      // The same after a start that found the data folder in an unexpected state (ADR-0051).
      messageStartFailed:
        'Die Datei ist kein Backup und lässt sich nicht wiederherstellen. Sie ist nicht verschlüsselt und enthält, was Heimro auf diesem Gerät noch findet: Einträge mit Papierkorb und Verlauf, ältere Datenbestände und Reste endgültig gelöschter Einträge. Fotos und Dokumente können fehlen. Wer die Datei hat, kann alles lesen. Heimro löscht sie vom Gerät, sobald diese Seite verlassen wird. Klappt das nicht, versucht Heimro es bei einem späteren Start noch einmal.',
      // The same after a failed repair (#305). It names the photos: they are usually still there.
      messageRepairFailed:
        'Die Datei ist kein Backup und lässt sich nicht wiederherstellen. Sie ist nicht verschlüsselt und enthält, was Heimro auf diesem Gerät noch findet: Fotos und Dokumente, Einträge mit Papierkorb und Verlauf, ältere Datenbestände und Reste endgültig gelöschter Einträge. Etwas davon kann fehlen. Wer die Datei hat, kann alles lesen. Heimro löscht sie vom Gerät, sobald diese Seite verlassen wird. Klappt das nicht, versucht Heimro es bei einem späteren Start noch einmal.',
      // Only the copies from before a restore (#736): every point of ADR-0061 §3.
      titleCopies: 'Kopien für den Support teilen?',
      messageCopies:
        'Die Datei ist kein Backup, und Heimro kann sie nicht wiederherstellen. Sie ist nur für den Support gedacht. Sie enthält die Kopien aus der Zeit vor einer Wiederherstellung: Einträge mit Papierkorb und Änderungsverlauf, aber ohne Fotos und Dokumente. Sie kann Einträge enthalten, die inzwischen endgültig gelöscht sind, und Kontaktdaten anderer Personen. Sie ist nicht verschlüsselt: Jeder, der die Datei bekommt, kann alles darin lesen. Heimro löscht sie vom Gerät, sobald diese Seite verlassen wird. Klappt das nicht, versucht Heimro es bei einem späteren Start noch einmal. Die Kopien selbst bleiben auf diesem Gerät.',
      share: 'Teilen',
      cancel: 'Abbrechen',
    },
    writingCopies:
      'Die Datei mit den Kopien wird erstellt. So lange kann Heimro nichts speichern. Diese Seite geöffnet lassen: Wer sie verlässt, bricht das Teilen ab.',
    writing:
      'Die Datei für den Support wird erstellt. Das kann bei vielen Fotos einige Minuten dauern. So lange kann Heimro nichts speichern. Diese Seite geöffnet lassen: Wer sie verlässt, bricht das Teilen ab.',
    // After sharing: the target app may still be reading the file. Leaving the screen deletes it, and so
    // does writing another one, such as that of the copies from before a restore.
    shared:
      'Heimro löscht die Datei für den Support, sobald diese Seite verlassen oder eine andere Datei für den Support erstellt wird. Deshalb die Seite erst verlassen, wenn die Datei am Ziel angekommen ist, und auch erst dann etwas anderes für den Support teilen.',
    // Deleting the file failed or cannot run, after it could not be shared, replaced (#748) or written (#767).
    notDeleted:
      'Die Datei für den Support liegt vielleicht noch auf diesem Gerät. Sie ist nicht verschlüsselt. Heimro löscht sie, sobald diese Seite verlassen wird. Klappt das nicht, versucht Heimro es bei einem späteren Start noch einmal.',
    // The file lacks something that is on the device (ADR-0050).
    missing: {
      title: 'Datei für den Support ist unvollständig',
      database:
        'Mindestens eine Datenbankdatei ließ sich nicht lesen. In der Datei für den Support können deshalb Einträge oder die letzten Änderungen fehlen.',
      // Instead of `database` for the copies from before a restore. It can be one the list does not show
      // (ADR-0061 §3).
      copies:
        'Mindestens eine Kopie ließ sich nicht lesen oder nicht sicher zuordnen und fehlt in der Datei.',
      storedFiles_one:
        '{{number}} Foto oder Dokument ließ sich nicht lesen und fehlt in der Datei.',
      storedFiles_other:
        '{{number}} Fotos oder Dokumente ließen sich nicht lesen und fehlen in der Datei.',
      folders:
        'Mindestens ein Ordner ließ sich nicht vollständig lesen. Was daraus fehlt, ist nicht bekannt.',
      shareAnyway:
        'Die Datei hilft dem Support trotzdem. Darin steht, dass etwas fehlt. Heimro hat an den Daten nichts verändert.',
    },
    // Below a backup that failed for too little storage while the file is still there.
    takesStorage:
      'Auch die Datei für den Support belegt noch Speicher. Heimro löscht sie, wenn diese Seite verlassen wird. Wurde sie geteilt, damit warten, bis sie am Ziel angekommen ist. Danach hierher zurückkehren und das Backup erneut erstellen.',
    // The same if deleting it failed or cannot run, so it may be gone (`notDeleted`).
    mayTakeStorage:
      'Vielleicht belegt auch die Datei für den Support noch Speicher. Heimro löscht sie, wenn diese Seite verlassen wird. Wurde sie geteilt, damit warten, bis sie am Ziel angekommen ist. Danach hierher zurückkehren und das Backup erneut erstellen.',
    // The title of Android's share dialog.
    shareDialogTitle: 'Daten für den Support teilen',
    failed: {
      title: 'Daten für den Support nicht geteilt',
      storageFull:
        'Auf dem Gerät ist zu wenig Speicher frei. Für die Datei müssen mindestens {{megabytes}} MB frei sein. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut teilen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      fileChanged:
        'Eine Datei hat sich geändert, während Heimro sie gelesen hat. Die Daten in Heimro sind nicht betroffen. Erneut teilen.',
      nothingFound:
        'Heimro hat auf diesem Gerät keine Daten gefunden, die sich für den Support teilen lassen. Es wurde nichts gelöscht. Den Support kontaktieren.',
      noCopiesFound:
        'Heimro hat gerade keine Kopie gefunden, die sich teilen lässt. Heimro hat dabei nichts gelöscht. Diese Seite verlassen und neu öffnen, dann liest Heimro die Liste neu. Stehen dort noch Kopien und klappt es wieder nicht, den Support kontaktieren.',
      error:
        'Beim Erstellen der Datei ist ein unerwarteter Fehler aufgetreten. Heimro hat an den Daten nichts verändert. Erneut teilen. Klappt es wieder nicht, den Support kontaktieren.',
      notShared:
        'Heimro konnte das Teilen nicht öffnen oder die Datei nicht lesen. Heimro hat an den Daten nichts verändert. Erneut teilen. Klappt es wieder nicht, den Support kontaktieren.',
    },
  },
  // The email draft of "Support kontaktieren" (#351, ADR-0012 §9). Fixed text only: the draft
  // adds error codes and counts below `diagnosisHeading`, never content (no names, addresses,
  // notes, values or file names).
  supportContact: {
    mailSubject: 'Heimro: Bitte um Hilfe',
    mailBody:
      'Hallo Heimro-Support,\n\nbitte hier beschreiben, was passiert ist und was zuletzt in Heimro getan wurde:\n\n',
    diagnosisHeading:
      'Technische Angaben für den Support (nur Fehlercodes, Anzahlen und Versionen, keine Inhalte):',
    noMailApp: {
      title: 'E-Mail nicht geöffnet',
      message:
        'Heimro konnte keinen E-Mail-Entwurf öffnen, weil auf diesem Gerät keine E-Mail-App eingerichtet ist. Eine E-Mail-App einrichten und erneut versuchen. Oder von einem anderen Gerät eine E-Mail an {{address}} schreiben.',
      retry: 'Erneut versuchen',
      close: 'Schließen',
    },
  },
  dataOperation: {
    restartRequired: {
      title: 'Bitte Heimro neu starten',
      message:
        'Backup und Wiederherstellung sind gerade nicht möglich. Eine Wiederherstellung ist noch nicht abgeschlossen, Heimro schließt sie beim nächsten Start ab. Die Daten sind sicher. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen.',
    },
    cleanupFailed: {
      backupTitle: 'Backup nicht gestartet',
      restoreTitle: 'Wiederherstellung nicht gestartet',
      // Never "unchanged": the cleanup also stops because `data/` is missing and `restore-staging/` may be
      // the only data (ADR-0012, addendum on #393). It changes nothing of the data in any case.
      message:
        'Vor einem Backup und vor einer Wiederherstellung räumt Heimro Reste früherer Vorgänge weg. Das hat nicht geklappt. An den Daten hat Heimro dabei nichts geändert. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen. Hilft auch das nicht, den Support kontaktieren. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
      retry: 'Erneut versuchen',
      support: 'Support kontaktieren',
    },
  },
  dataAccess: {
    error: {
      notSavedTitle: 'Nicht gespeichert',
      maybeSavedTitle: 'Speichern nicht bestätigt',
      alreadySavedTitle: 'Bereits gespeichert',
      notLoadedTitle: 'Daten nicht geladen',
      restartRequiredTitle: 'Bitte Heimro neu starten',
      dataReplacedTitle: 'Daten neu geladen',
      unreadableTitle: 'Eintrag nicht lesbar',
      unexpectedTitle: 'Etwas ist schiefgelaufen',
      entryDeletedTitle: 'Eintrag gelöscht',
      // "Neu laden" of a form found it in the trash or gone (#750). An unconfirmed save may have
      // landed before, so never that something was or was not saved.
      entryDeleted:
        'Der Eintrag ist gelöscht. Die Eingaben bleiben hier stehen. Liegt der Eintrag noch im Papierkorb, ihn zuerst unter „Mehr“ wiederherstellen. Danach hier neu laden, um den aktuellen Stand zu sehen. Ist er nicht mehr im Papierkorb, ihn neu anlegen.',
      // "Neu laden" of the form of a new entry found what it belongs to deleted (#760). The entry may
      // have landed and gone to the trash with it, so never that something was or was not saved.
      propertyDeletedTitle: 'Zuhause gelöscht',
      propertyDeleted:
        'Das Zuhause, zu dem dieser Eintrag gehört, ist gelöscht. Die Eingaben bleiben hier stehen. Liegt es noch im Papierkorb, es zuerst unter „Mehr“ wiederherstellen. Danach hier neu laden, um den aktuellen Stand zu sehen. Ist es nicht mehr im Papierkorb, den Eintrag in einem anderen Zuhause neu anlegen.',
      floorDeletedTitle: 'Geschoss gelöscht',
      floorDeleted:
        'Das Geschoss, zu dem dieser Eintrag gehört, ist gelöscht. Die Eingaben bleiben hier stehen. Liegt es noch im Papierkorb, es zuerst unter „Mehr“ wiederherstellen. Danach hier neu laden, um den aktuellen Stand zu sehen. Ist es nicht mehr im Papierkorb, den Eintrag in einem anderen Geschoss neu anlegen.',
      roomDeletedTitle: 'Raum gelöscht',
      roomDeleted:
        'Der Raum, zu dem dieser Eintrag gehört, ist gelöscht. Die Eingaben bleiben hier stehen. Liegt er noch im Papierkorb, ihn zuerst unter „Mehr“ wiederherstellen. Danach hier neu laden, um den aktuellen Stand zu sehen. Ist er nicht mehr im Papierkorb, den Eintrag in einem anderen Raum neu anlegen.',
      writesBlocked:
        'Gerade stellt Heimro Daten aus einem Backup wieder her oder schreibt die Daten für den Support. Solange das läuft, ändert Heimro keine Daten. Es wurde nichts geändert. Warten, bis der Vorgang abgeschlossen ist, dann erneut speichern.',
      storageFull:
        'Auf dem Gerät ist kein Speicher mehr frei. Es wurde nichts geändert. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen.',
      writeFailed:
        'Beim Speichern hat das Gerät einen Fehler gemeldet. Es wurde nichts geändert. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
      commitUncertain:
        'Beim Abschließen des Speicherns hat das Gerät einen Fehler gemeldet. Die Änderung ist vielleicht trotzdem gespeichert. Neu laden und prüfen, ob sie da ist. Fehlt sie, erneut speichern.',
      entityNotFound:
        'Der Eintrag ist nicht mehr vorhanden. Es wurde nichts geändert. Neu laden, um den aktuellen Stand zu sehen.',
      entityDeleted:
        'Der Eintrag, zu dem die Änderung gehört, liegt im Papierkorb. Es wurde nichts geändert. Den Eintrag zuerst aus dem Papierkorb wiederherstellen, dann neu laden und erneut speichern.',
      entityExists:
        'Die Änderung war schon beim vorigen Versuch gespeichert worden. Neu laden, um sie zu sehen.',
      orderMismatch:
        'Die Liste hat sich inzwischen geändert, deshalb wurde die neue Reihenfolge nicht gespeichert. Neu laden und erneut sortieren.',
      assignmentMismatch:
        'Die gewählte Zuordnung passt nicht zu den gespeicherten Daten, zum Beispiel gehört die Wand zu einem anderen Raum. Es wurde nichts geändert. Neu laden und die Zuordnung neu wählen.',
      // Only about the reading: an unconfirmed save may have landed before "Neu laden" failed (#750).
      readFailed:
        'Beim Lesen der Daten hat das Gerät einen Fehler gemeldet. Das Lesen selbst verändert die Daten nicht. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
      rollbackFailed:
        'Beim Speichern ist ein Fehler aufgetreten, und Heimro konnte den Vorgang nicht sauber abbrechen. Damit nichts Halbfertiges weitergeschrieben wird, speichert Heimro bis zum Neustart nichts mehr. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen.',
      restartRequired:
        'Ein früherer Speichervorgang konnte nicht sauber abgebrochen werden. Bisher Gespeichertes bleibt erhalten. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen.',
      // A dialog over the old data was still open when a restore replaced them (#304).
      dataReplaced:
        'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Dieser Vorgang gehörte zum Stand davor und wurde nicht ausgeführt. Den Eintrag neu öffnen und erneut versuchen.',
      storedValueUnreadable:
        'Ein gespeicherter Eintrag hat ein Format, das diese Version von Heimro nicht kennt. Heimro hat ihn nicht verändert. Heimro aktualisieren. Hilft das nicht, den Support kontaktieren.',
      unexpected:
        'Beim Laden oder Speichern ist ein unerwarteter Fehler aufgetreten. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
      action: {
        retry: 'Erneut versuchen',
        reload: 'Neu laden',
        manageStorage: 'Speicher verwalten',
      },
    },
  },
  // Safe mode after a failed database start (ADR-0011 point 7, ADR-0012 amendment 4).
  safeMode: {
    title: {
      cannotOpen: 'Daten können nicht geöffnet werden',
      updateApp: 'Bitte Heimro aktualisieren',
      storageFull: 'Zu wenig Speicher frei',
      restartRequired: 'Bitte Heimro neu starten',
      repairFailed: 'Wiederherstellung nicht abgeschlossen',
    },
    message: {
      databaseNewerThanApp:
        'Die Daten auf diesem Gerät stammen von einer neueren Version von Heimro. Diese Version kann sie nicht öffnen und hat sie nicht verändert. Heimro aktualisieren und wieder öffnen. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren. Ein Backup, das jetzt erstellt wird, lässt sich erst nach dem Update wiederherstellen und kann ein früheres Backup auf diesem Gerät ersetzen. Ein älteres Backup wiederherzustellen ersetzt die neueren Daten auf diesem Gerät.',
      migrationHistoryMismatch:
        'Die Daten auf diesem Gerät passen nicht zu dieser Version von Heimro. Heimro hat sie deshalb nicht geöffnet und nicht verändert. Heimro aktualisieren und wieder öffnen. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren. Ein Backup, das jetzt erstellt wird, lässt sich mit dieser Version nicht wiederherstellen und kann ein früheres Backup auf diesem Gerät ersetzen, das sich vielleicht noch wiederherstellen lässt.',
      migrationFailed:
        'Heimro konnte die Daten nicht auf den Stand dieser Version bringen und hat den Vorgang abgebrochen. Die Daten sind sicher. Erneut versuchen. Klappt es wieder nicht, Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Erscheint diese Meldung wieder, Heimro aktualisieren. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren. Ein Backup, das jetzt erstellt wird, lässt sich mit dieser Version vielleicht nicht wiederherstellen und kann ein früheres Backup auf diesem Gerät ersetzen.',
      snapshotFailed:
        'Bevor Heimro die Daten auf den Stand dieser Version bringt, legt es eine Kopie der Daten an. Das ist nicht gelungen, deshalb hat Heimro die Daten nicht verändert. Erneut versuchen. Klappt es wieder nicht, Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Erscheint diese Meldung wieder, Heimro aktualisieren. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren. Ein Backup, das jetzt erstellt wird, kann ein früheres Backup auf diesem Gerät ersetzen.',
      storageFull:
        'Auf dem Gerät ist zu wenig Speicher frei, deshalb konnte Heimro die Daten nicht öffnen. Die Daten sind sicher. Nicht mehr benötigte Dateien oder Apps löschen und erneut versuchen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      storageFullAtLeast:
        'Auf dem Gerät ist zu wenig Speicher frei, deshalb konnte Heimro die Daten nicht öffnen. Die Daten sind sicher. Zum Öffnen müssen mindestens {{megabytes}} MB frei sein. Nicht mehr benötigte Dateien oder Apps löschen und erneut versuchen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
      restartRequired:
        'Beim Öffnen der Daten ist ein Fehler aufgetreten, und Heimro konnte den Vorgang nicht sauber abbrechen. Die Daten sind sicher. Damit nichts Halbfertiges weitergeschrieben wird, Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen.',
      dataFolderUnexpected:
        'Heimro hat Reste einer unterbrochenen Wiederherstellung gefunden, oder die Daten liegen nicht so, wie Heimro sie erwartet. Damit nichts verloren geht, hat Heimro die Daten weder geöffnet noch verändert. Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Erscheint diese Meldung nach dem Neustart wieder, Heimro aktualisieren. Hilft auch das nicht, vorhandene Backups teilen und den Support kontaktieren. Die App und ihre Daten nicht löschen und die App nicht neu installieren: Auf diesem Gerät kann die letzte Kopie der Daten liegen.',
      // An interrupted restore could not be repaired (#305). Never "unchanged" or "not opened": the
      // repair may have renamed folders and opened the restored data already.
      // Freeing storage can help, but the cause is not known, so the text never says it is full (ADR-0056).
      repairFailed:
        'Eine Wiederherstellung wurde unterbrochen, und Heimro konnte sie nicht zu Ende bringen. Deshalb zeigt Heimro keine Daten an. Heimro hat die Daten nicht gelöscht, sie liegen weiter auf diesem Gerät.\n\nErneut versuchen. Klappt es wieder nicht, Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Erscheint diese Meldung wieder, das Telefon neu starten.\n\nAuch Speicher freigeben kann helfen: Nicht mehr benötigte Dateien oder Apps löschen und erneut versuchen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren. Auch keine Backups löschen.\n\nErscheint diese Meldung immer noch, Heimro aktualisieren. Hilft auch das nicht, vorhandene Backups teilen und den Support kontaktieren. Die App und ihre Daten nicht löschen und die App nicht neu installieren: Auf diesem Gerät kann die letzte Kopie der Daten liegen.',
      // Also for other causes than a failed restore, so it names none (#305, ADR-0046 §5).
      // A restore that ends before the swap locks the data but leaves the forms of other tabs open (#758).
      repairRestartRequired:
        'Heimro kann gerade nicht sicher auf die Daten zugreifen. Heimro hat die Daten nicht gelöscht, sie liegen weiter auf diesem Gerät. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen. Erscheint diese Meldung wieder, das Telefon neu starten. Hilft auch das nicht, vorhandene Backups teilen und den Support kontaktieren. Die App und ihre Daten nicht löschen und die App nicht neu installieren: Auf diesem Gerät kann die letzte Kopie der Daten liegen.',
      // On the backup screen, whose buttons share what is left; what to try next is on Home.
      repairFailedWaysOut:
        'Eine Wiederherstellung wurde unterbrochen, und Heimro konnte sie nicht zu Ende bringen. Heimro hat die Daten nicht gelöscht, sie liegen weiter auf diesem Gerät. Solange das so ist, ist kein neues Backup möglich. Unter „Home“ steht, was jetzt helfen kann. Hilft das nicht, den Support kontaktieren. Die App und ihre Daten nicht löschen und die App nicht neu installieren: Auf diesem Gerät kann die letzte Kopie der Daten liegen.',
      // The same place once only a restart helps: the restored data may be complete by then.
      repairRestartRequiredWaysOut:
        'Heimro kann gerade nicht sicher auf die Daten zugreifen. Heimro hat die Daten nicht gelöscht, sie liegen weiter auf diesem Gerät. Bis zum Neustart ist kein neues Backup möglich. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen. Erscheint diese Meldung wieder, das Telefon neu starten. Hilft auch das nicht, den Support kontaktieren. Die App und ihre Daten nicht löschen und die App nicht neu installieren: Auf diesem Gerät kann die letzte Kopie der Daten liegen.',
      unexpected:
        'Beim Öffnen der Daten ist ein unerwarteter Fehler aufgetreten. Heimro zeigt deshalb keine Daten an und verändert nichts an ihnen. Erneut versuchen. Klappt es wieder nicht, Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Erscheint diese Meldung wieder, Heimro aktualisieren. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren. Ein Backup, das jetzt erstellt wird, kann ein früheres Backup auf diesem Gerät ersetzen.',
    },
    action: {
      manageStorage: 'Speicher verwalten',
      retry: 'Erneut versuchen',
      createBackup: 'Backup erstellen',
      restoreBackup: 'Backup wiederherstellen',
      // On Home, after `dataFolderUnexpected`: opens the backup screen.
      waysOut: 'Backups und Support',
      // After a failed repair, next to `contactSupport`; opens the backup screen as well.
      shareWhatIsLeft: 'Backups und Daten teilen',
      contactSupport: 'Support kontaktieren',
    },
  },
  // Asked before a manual backup in safe mode when a previous one may be on the device (#355,
  // ADR-0012 §6 and B8): the new backup replaces it, and this version may not restore the new one.
  safeModeBackupConfirmation: {
    title: 'Vorheriges Backup ersetzen?',
    // The texts below hold one of these two as `dated` and `olderDated` (#686).
    dated: 'vom {{date}}',
    dateUnknown: '(Datum unbekannt)',
    message: {
      shareable:
        'Auf diesem Gerät liegt ein Backup {{dated}}. Ein neues Backup löscht es, außer es enthält vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammt vielleicht aus anderen Daten. Diese Version von Heimro kann das neue Backup vielleicht nicht wiederherstellen, das vorherige vielleicht schon. Das vorherige deshalb zuerst teilen und sicher ablegen, zum Beispiel auf einem Computer.',
      notShareable:
        'Auf diesem Gerät liegt ein Backup {{dated}}. Ein neues Backup löscht es, außer es enthält vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammt vielleicht aus anderen Daten. Diese Version von Heimro kann das neue Backup vielleicht nicht wiederherstellen, das vorherige vielleicht schon. Heimro kann das vorherige gerade nicht lesen und deshalb nicht zum Teilen anbieten. Um es zu behalten, abbrechen und Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen und das Backup erneut starten.',
      // The newest backup that goes cannot be read, an older one that goes too can (#124).
      olderShareable:
        'Auf diesem Gerät liegen ein Backup {{dated}} und ein älteres {{olderDated}}. Ein neues Backup löscht die vorherigen Backups, außer sie enthalten vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammen vielleicht aus anderen Daten. Diese Version von Heimro kann das neue Backup vielleicht nicht wiederherstellen, die vorherigen vielleicht schon. Heimro kann das Backup {{dated}} gerade nicht lesen und deshalb nicht zum Teilen anbieten. Das ältere {{olderDated}} deshalb zuerst teilen und sicher ablegen, zum Beispiel auf einem Computer. Um auch das Backup {{dated}} zu behalten, abbrechen und Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen und das Backup erneut starten.',
      unknown:
        'Heimro konnte nicht prüfen, ob auf diesem Gerät schon ein Backup liegt. Ein neues Backup löscht ein vorheriges, außer es enthält vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammt vielleicht aus anderen Daten. Diese Version von Heimro kann das neue Backup vielleicht nicht wiederherstellen. Um ein vorheriges Backup zu behalten, abbrechen und Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen und das Backup erneut starten.',
    },
    // After sharing returned: on Android that also happens when the chooser was closed without
    // an app, so the text asks instead of confirming.
    afterShare: {
      title: 'Vorheriges Backup sicher abgelegt?',
      message:
        'Ist das Backup {{dated}} sicher abgelegt, zum Beispiel auf einem Computer? Erst dann das neue Backup erstellen. Es löscht das vorherige auf diesem Gerät, außer es enthält vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammt vielleicht aus anderen Daten.',
      // After sharing the older backup of `message.olderShareable` (#124).
      messageOlder:
        'Ist das Backup {{dated}} sicher abgelegt, zum Beispiel auf einem Computer? Erst dann das neue Backup erstellen. Es löscht die vorherigen Backups auf diesem Gerät, außer sie enthalten vielleicht Fotos oder Dokumente, die auf dem Gerät fehlen, oder stammen vielleicht aus anderen Daten.',
    },
    action: {
      sharePrevious: 'Vorheriges teilen',
      shareOlder: 'Älteres teilen',
      shareAgain: 'Erneut teilen',
      createBackup: 'Neues Backup erstellen',
      cancel: 'Abbrechen',
      back: 'Zurück',
    },
    shareFailed: {
      title: 'Backup nicht geteilt',
      message:
        'Heimro konnte das Teilen auf diesem Gerät nicht öffnen. Das vorherige Backup liegt unverändert auf dem Gerät. Erneut teilen. Klappt es wieder nicht, Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen.',
    },
  },
  // All the app shows while it finishes or undoes an interrupted restore at the start (#304).
  restoreRepair: {
    title: 'Wiederherstellung wird abgeschlossen',
    message:
      'Heimro bringt eine unterbrochene Wiederherstellung zu Ende. Das kann etwas dauern. Heimro bitte offen lassen, bis die Daten erscheinen.',
  },
  // Asked before a restore that replaces data (`restore-confirmation.ts`, #511, ADR-0012 §6).
  restoreConfirmation: {
    title: 'Daten in Heimro ersetzen?',
    replaces:
      'Das Backup ersetzt die Daten, die jetzt in Heimro sind. Was nicht im Backup steht, zeigt Heimro danach nicht mehr.',
    // Without a safety backup the restore ends or asks a second time (`folderFallback`).
    safetyBackup:
      'Vorher legt Heimro ein Sicherheits-Backup der jetzigen Daten an. Klappt das nicht, ersetzt Heimro nichts, ohne noch einmal zu fragen.',
    // Names the replacing: the lines before it can speak of closing the app (#766).
    unsavedInput:
      'Nicht gespeicherte Eingaben auf anderen Seiten gehen beim Ersetzen verloren. Sie deshalb vorher speichern.',
    // Before restoring a backup of the lists. `chosen` always (#723); `name` is what its list calls it. The
    // others while the lists have another one (#517, ADR-0034 §4). `moment` is that of the chosen one.
    // `unknown` if nobody knows from when its data is.
    listed: {
      chosen: 'Ausgewählt ist: {{name}}.',
      later:
        'Auf diesem Gerät liegt auch ein Backup mit einem späteren Datum. Änderungen nach dem {{moment}} fehlen in dem Backup, das wiederhergestellt wird.',
      unknown:
        'Heimro kann nicht sicher sagen, von wann die Daten in diesem Backup sind. Vielleicht liegt auf diesem Gerät ein neueres. Änderungen, die nach diesem Backup dazugekommen sind, fehlen darin.',
    },
    // The safety backup of an earlier restore. It goes only once the new one takes its place.
    previous: {
      dated: 'Auf diesem Gerät liegt schon ein Sicherheits-Backup vom {{moment}}.',
      dateUnknown:
        'Auf diesem Gerät liegt schon ein Sicherheits-Backup. Heimro kann nicht lesen, von wann es ist.',
      // Without a number: only the restore itself finds out (ADR-0048 §5).
      replaced:
        'Gelingen das neue Sicherheits-Backup und die Wiederherstellung, wird das alte ersetzt und ist dann gelöscht. Es kann Fotos oder Dokumente enthalten, die auf dem Gerät jetzt fehlen.',
      // The question lies over `backup.unencrypted`, as `folderFallback.share.first` does.
      shareFirst:
        'Das alte deshalb zuerst teilen und sicher ablegen, zum Beispiel auf einem Computer. Es ist nicht verschlüsselt: Wer die Datei hat, kann alles lesen.',
      notShareable:
        'Heimro kann das alte gerade nicht vollständig lesen und deshalb nicht zum Teilen anbieten. Um es zu behalten, abbrechen. Vielleicht kann Heimro es nach einem Neustart lesen.',
      unknown:
        'Heimro konnte nicht prüfen, ob auf diesem Gerät schon ein Sicherheits-Backup liegt. Gelingen das neue und die Wiederherstellung, wird ein altes ersetzt und ist dann gelöscht. Es kann Fotos oder Dokumente enthalten, die auf dem Gerät jetzt fehlen. Um es zu behalten, abbrechen. Vielleicht kann Heimro es nach einem Neustart prüfen.',
      // The user restores from it (ADR-0055 §4).
      stays:
        'Heimro stellt dieses Sicherheits-Backup wieder her. Es bleibt danach auf diesem Gerät, auch wenn ein neues dazukommt.',
    },
    // Sharing returned: on Android that also happens without a target, so the text asks.
    afterShare: {
      title: 'Sicherheits-Backup sicher abgelegt?',
      message:
        'Ist das alte Sicherheits-Backup am Ziel angekommen, zum Beispiel auf einem Computer? Erst dann ersetzen: Gelingen das neue und die Wiederherstellung, ist das alte auf diesem Gerät gelöscht.',
    },
    action: {
      shareAgain: 'Erneut teilen',
      cancel: 'Abbrechen',
      replace: 'Ersetzen',
      back: 'Zurück',
    },
  },
  // The second question, during a restore that can make no safety backup because the data cannot be read
  // (`folder-fallback-questions.ts`, #511, ADR-0052). Never "beschädigt": nothing proves that.
  folderFallback: {
    title: 'Ohne Sicherheits-Backup ersetzen?',
    cause: {
      noHandle:
        'Heimro kann die Datenbank mit den jetzigen Einträgen nicht lesen und deshalb kein Sicherheits-Backup anlegen. Das kann auch nur vorübergehend sein.',
      database:
        'Heimro kann die Datenbank mit den jetzigen Einträgen auch nach einem Neustart nicht lesen und deshalb kein Sicherheits-Backup anlegen.',
      storedFiles:
        'Heimro kann einzelne Dateien von Fotos oder Dokumenten auch nach einem Neustart nicht lesen und deshalb kein Sicherheits-Backup anlegen.',
    },
    // Before `restoreEnd.restart.closeApp`.
    restartFirst:
      'Deshalb zuerst abbrechen, Heimro neu starten und die Wiederherstellung dann noch einmal versuchen.',
    kept: 'Beim Ersetzen bleiben die jetzigen Daten als Ordner auf diesem Gerät. Diese Version von Heimro kann sie aber nicht wieder öffnen, und wer die App löscht, löscht auch diesen Ordner.',
    cancelled: 'Beim Abbrechen bleiben die Daten, wie sie sind.',
    share: {
      // The question lies over the running restore, where `backup.unencrypted` cannot be seen (ADR-0044).
      first:
        'Auf diesem Gerät liegt ein selbst erstelltes Backup vom {{moment}}. Es zuerst teilen und sicher ablegen, zum Beispiel auf einem Computer. Es ist nicht verschlüsselt: Wer die Datei hat, kann alles lesen.',
      // The restore holds the data lock, so nothing else can be shared from here.
      others:
        'Um etwas anderes zu teilen: abbrechen, auf dem Backup-Bildschirm teilen und die Wiederherstellung danach erneut starten.',
      elsewhere:
        'Zuerst vorhandene Backups teilen. Das geht hier gerade nicht: abbrechen, auf dem Backup-Bildschirm teilen und die Wiederherstellung danach erneut starten.',
    },
    afterShare: {
      title: 'Backup sicher abgelegt?',
      message:
        'Ist das Backup am Ziel angekommen, zum Beispiel auf einem Computer? Erst dann die Daten ersetzen.',
    },
    shareFailed:
      'Heimro konnte das Teilen nicht öffnen oder die Backup-Datei nicht lesen. Die Daten in Heimro sind unverändert. Erneut teilen. Klappt es wieder nicht, zurückgehen, die Wiederherstellung abbrechen und das Backup auf dem Backup-Bildschirm teilen.',
    action: {
      share: 'Backup teilen',
      replace: 'Trotzdem ersetzen',
    },
  },
  // Over all screens from the start of a restore until its result was confirmed (#367).
  shownRestore: {
    running: {
      title: 'Backup wird wiederhergestellt',
      message:
        'Das kann bei vielen Fotos einige Minuten dauern. Heimro bitte offen lassen, bis hier das Ergebnis steht.',
    },
    step: {
      starting: 'Die Wiederherstellung wird vorbereitet …',
      'waiting-for-save': 'Heimro speichert noch ein Foto oder Dokument. Danach geht es weiter …',
      copying: 'Das Backup wird kopiert: {{percent}} %',
      checking: 'Das Backup wird geprüft, und die bisherigen Daten werden gesichert …',
      swapping: 'Die Daten werden ausgetauscht …',
    },
    cancel: 'Abbrechen',
    cancelling: 'Die Wiederherstellung wird abgebrochen …',
    noCancel: 'Abbrechen geht jetzt nicht mehr.',
    // Never "unchanged": it can hang after the data was exchanged as well.
    stuck: {
      title: 'Wiederherstellung reagiert nicht mehr',
      message:
        'Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Heimro stellt dabei fest, welche Daten gelten. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
    },
  },
  // A restore where the app found no data (#518, ADR-0057), as far as the texts for one that replaces data
  // would be wrong. Never that data from before is back or that a safety backup was made, and older data
  // only as possible: nobody looked.
  restoreWithoutData: {
    // On the backup screen, above the button; the ways to share stand further up.
    intro:
      'Heimro findet auf diesem Gerät gerade keine Daten, die es öffnen kann. Deshalb zuerst weiter oben vorhandene Backups und die Daten für den Support teilen. Danach hier eine Backup-Datei wählen, zum Beispiel aus „Dateien“, oder weiter oben ein Backup von diesem Gerät. Bevor Heimro das Backup wiederherstellt, fragt es noch einmal nach.',
    confirmation: {
      title: 'Backup wiederherstellen?',
      olderData:
        'Auf diesem Gerät können noch ältere Daten liegen. Sie bleiben dort, aber Heimro legt kein Sicherheits-Backup davon an. Danach zeigt Heimro die Daten aus dem Backup.',
      // The copies before a migration (`snapshots/`, ADR-0057 §5). After the restore the backup screen shares
      // only those it recognises, and only until an update deletes them (ADR-0061 §3 and §4).
      copies:
        'Vielleicht hat Heimro vor früheren Updates Kopien der Einträge angelegt. Sie lassen sich jetzt als Daten für den Support teilen. Nach der Wiederherstellung geht das vielleicht auch noch, aber ein späteres Update kann sie löschen.',
      shareFirst:
        'Deshalb zuerst vorhandene Backups und die Daten für den Support teilen und sicher ablegen, zum Beispiel auf einem Computer. Danach die Wiederherstellung erneut starten.',
      share: 'Zuerst teilen',
      restore: 'Wiederherstellen',
    },
    // Instead of those of `shownRestore.step`.
    step: {
      checking: 'Das Backup wird geprüft …',
      swapping: 'Die Daten aus dem Backup werden übernommen …',
    },
    // Instead of those of `restoreEnd`.
    end: {
      undone: {
        title: 'Wiederherstellung nicht abgeschlossen',
        message:
          'Heimro konnte die Daten aus dem Backup nicht übernehmen und zeigt deshalb weiterhin keine Daten an. An den anderen Daten auf dem Gerät hat sich nichts geändert.',
        olderData:
          'Stehen auf dem Backup-Bildschirm ältere Daten, können darin neuere Einträge sein als im Backup. Sie dann nicht löschen und den Support kontaktieren.',
      },
      cancelled:
        'Aus dem Backup wurde nichts übernommen, und an den anderen Daten auf dem Gerät hat sich nichts geändert. Um das Backup doch zu übernehmen, die Wiederherstellung erneut starten.',
      // Without data no form opens and no photo is taken, so nothing is lost by closing the app (#758).
      noResult:
        'Beim Start der Wiederherstellung ist ein unerwarteter Fehler aufgetreten. An den Daten auf dem Gerät hat sich nichts geändert. Erneut versuchen. Klappt es wieder nicht, Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen und die Wiederherstellung noch einmal starten. Hilft auch das nicht, den Support kontaktieren.',
      restart: {
        unchanged:
          'Heimro hat die Wiederherstellung beendet, bevor Daten aus dem Backup übernommen wurden. An den anderen Daten auf dem Gerät hat sich nichts geändert. Bis zum Neustart kann Heimro nicht mehr sicher auf die Daten zugreifen.',
        unclear:
          'Heimro konnte die Wiederherstellung nicht abschließen und kann noch nicht sagen, ob die Daten aus dem Backup übernommen sind. An den anderen Daten auf dem Gerät hat sich nichts geändert. Nach dem Neustart stellt Heimro das fest.',
        next: 'Zeigt Heimro danach keine Daten an, die Wiederherstellung auf dem Backup-Bildschirm erneut starten.',
      },
    },
  },
  // The end of a restore that was neither refused nor failed with a code (`restore-end-message.ts`,
  // #503). Never "beschädigt": no outcome proves that.
  restoreEnd: {
    notRestoredTitle: 'Nicht wiederhergestellt',
    restored: {
      title: 'Backup wiederhergestellt',
      open: 'Heimro zeigt jetzt die Daten aus dem Backup.',
      // Safe mode on Home then names the cause.
      notOpenTitle: 'Backup wiederhergestellt, aber nicht geöffnet',
      notOpen:
        'Die Daten aus dem Backup sind auf diesem Gerät, aber Heimro konnte sie nicht öffnen. Nach „Weiter“ steht unter „Home“, was jetzt helfen kann. Die App und ihre Daten nicht löschen und die App nicht neu installieren, sonst gehen die Daten verloren.',
      missingFiles_one:
        '{{number}} Foto oder Dokument fehlt, weil es schon im Backup nicht enthalten war. Alles andere aus dem Backup ist da.',
      missingFiles_other:
        '{{number}} Fotos oder Dokumente fehlen, weil sie schon im Backup nicht enthalten waren. Alles andere aus dem Backup ist da.',
    },
    // The data before the restore, once the restored data is final (ADR-0055 §4 and "Consequences").
    earlierData: {
      kept: 'Die bisherigen Daten bleiben in einem Ordner auf diesem Gerät und belegen Speicher, bis sie auf dem Backup-Bildschirm gelöscht werden. Darin können auch Dateien von Fotos und Dokumenten liegen, die in Heimro schon endgültig gelöscht wurden.',
      // While the restored data is not open, nobody has seen yet whether it is all there.
      keepUntilOpen:
        'Den Ordner erst löschen, wenn Heimro die Daten aus dem Backup geöffnet hat und darin nichts fehlt, was noch gebraucht wird.',
      noSafetyBackup:
        'Von diesen bisherigen Daten gibt es kein Sicherheits-Backup. Den Ordner deshalb erst löschen, wenn sie sicher nicht mehr gebraucht werden.',
      // Instead of the two above, so there is one advice only.
      noSafetyBackupNotOpen:
        'Von diesen bisherigen Daten gibt es kein Sicherheits-Backup. Den Ordner deshalb erst löschen, wenn Heimro die Daten aus dem Backup geöffnet hat und die bisherigen Daten sicher nicht mehr gebraucht werden.',
      safetyBackupLacks_one:
        'Im Sicherheits-Backup dieser bisherigen Daten fehlt {{number}} Foto oder Dokument, weil es schon vorher auf diesem Gerät gefehlt hat.',
      safetyBackupLacks_other:
        'Im Sicherheits-Backup dieser bisherigen Daten fehlen {{number}} Fotos oder Dokumente, weil sie schon vorher auf diesem Gerät gefehlt haben.',
    },
    undone: {
      title: 'Wiederherstellung rückgängig gemacht',
      open: 'Heimro konnte die Daten aus dem Backup nicht übernehmen. Die bisherigen Daten sind wieder da: Es gilt der Stand von vor der Wiederherstellung.',
      notOpen:
        'Heimro konnte die Daten aus dem Backup nicht übernehmen. Die bisherigen Daten sind weiter auf diesem Gerät: Es gilt der Stand von vor der Wiederherstellung. Heimro konnte sie danach nicht öffnen. Nach „Weiter“ steht unter „Home“, was jetzt helfen kann. Die App und ihre Daten nicht löschen und die App nicht neu installieren, sonst gehen die Daten verloren.',
      nextBackup:
        'Die Ursache kann am Gerät oder am Backup liegen. Die Wiederherstellung erneut starten. Klappt es wieder nicht, ein anderes Backup verwenden oder den Support kontaktieren.',
      nextDevice:
        'Die Ursache liegt an diesem Gerät, nicht am Backup. Die Wiederherstellung erneut starten. Klappt es wieder nicht, Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen und es noch einmal versuchen. Ist auf dem Gerät wenig Speicher frei, vorher nicht mehr benötigte Dateien oder andere Apps löschen. Hilft auch das nicht, den Support kontaktieren.',
    },
    cancelled: {
      title: 'Wiederherstellung abgebrochen',
      message:
        'Die Daten sind unverändert, und aus dem Backup wurde nichts übernommen. Um es doch zu übernehmen, die Wiederherstellung erneut starten.',
    },
    fallbackDeclined:
      'Die Daten sind unverändert. Heimro konnte die bisherigen Daten nicht vollständig lesen und deshalb kein Sicherheits-Backup davon anlegen. Ohne Zustimmung, sie nur als Ordner auf dem Gerät zu behalten, stellt Heimro nichts wieder her. Um das Backup doch zu übernehmen, die Wiederherstellung erneut starten und bei dieser Frage zustimmen.',
    noResult:
      'Beim Start der Wiederherstellung ist ein unerwarteter Fehler aufgetreten. Die Daten sind unverändert. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und die Wiederherstellung noch einmal starten. Hilft auch das nicht, den Support kontaktieren.',
    // Only closing the app completely helps.
    restart: {
      title: 'Bitte Heimro neu starten',
      restoredTitle: 'Backup wiederhergestellt: bitte Heimro neu starten',
      restored:
        'Die Daten aus dem Backup gelten jetzt, daran ändert sich nichts mehr. Heimro konnte nur die letzten Schritte danach nicht beenden und zeigt die Daten erst nach einem Neustart.',
      unchanged:
        'Heimro hat die Wiederherstellung beendet, bevor sich an den Daten etwas geändert hat. Bis zum Neustart kann Heimro nicht mehr sicher auf die Daten zugreifen.',
      // Before the user types on: the forms below are still open, but every save is refused.
      openForms:
        'Eingaben in offenen Formularen bleiben stehen, lassen sich aber nicht mehr speichern. Beim Schließen von Heimro gehen sie verloren. Wichtiges deshalb vorher an einem anderen Ort notieren.',
      'earlier-data':
        'Heimro konnte die Wiederherstellung nicht abschließen. Die bisherigen Daten bleiben erhalten.',
      // The number of the restore may be in the restored data (ADR-0055 §1): the next start finds out.
      unclear:
        'Heimro konnte die Wiederherstellung nicht abschließen und kann noch nicht sagen, ob die bisherigen Daten oder die Daten aus dem Backup gelten. Die bisherigen Daten sind nicht gelöscht. Nach dem Neustart prüft Heimro, welche Daten gelten.',
      closeApp:
        'Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Dann Heimro wieder öffnen. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
      next: 'Danach die Wiederherstellung erneut starten.',
      nextIfEarlierData:
        'Zeigt Heimro danach die bisherigen Daten, die Wiederherstellung erneut starten.',
    },
    // Manual backups that could not be protected (ADR-0048, ADR-0054). A restore deletes none of them;
    // an earlier safety backup it does replace, so the texts speak only of those the user made.
    warning: {
      notProtected_one:
        'Heimro konnte das selbst erstellte Backup vom {{moment}} nicht prüfen oder nicht als geschützt kennzeichnen. Die Wiederherstellung hat es nicht gelöscht. Das nächste Backup prüft es erneut.',
      notProtected_other:
        '{{number}} selbst erstellte Backups konnte Heimro nicht prüfen oder nicht als geschützt kennzeichnen. Das neueste davon ist vom {{moment}}. Die Wiederherstellung hat keines davon gelöscht. Das nächste Backup prüft sie erneut.',
      noneChecked:
        'Heimro konnte nicht prüfen, welche selbst erstellten Backups auf diesem Gerät liegen. Die Wiederherstellung hat keines davon gelöscht. Das nächste Backup prüft sie erneut.',
    },
    action: {
      retry: 'Erneut versuchen',
      'contact-support': 'Support kontaktieren',
      continue: 'Weiter',
    },
  },
  // A restore that did not begin (`restore-start-message.ts`, #504). The lines in this order: the reason,
  // `untouched`, then what to do, with `restoreEnd.restart.closeApp` between the texts below.
  restoreStart: {
    title: 'Wiederherstellung nicht gestartet',
    // One text per reason, all in the user's words.
    reason: {
      // The guard does not say whether it is a photo or a document, so the text names both places. If the
      // photo screen never opened, neither has anything, and only a restart can help (#719).
      'photo-save-open':
        'Ein neues Foto oder Dokument ist noch nicht fertig gespeichert. Es zuerst speichern oder verwerfen: Ein Foto wartet unter „Home“, ein Dokument unter „Dokumente“ oder „Home“ auf der Seite „Dokument hinzufügen“. Danach die Wiederherstellung erneut starten. Ist dort nichts davon zu sehen, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und die Wiederherstellung erneut starten.',
      'restore-running':
        'Eine andere Wiederherstellung läuft schon oder beginnt gerade. Warten, bis sie beendet ist, und Heimro so lange offen lassen. Danach die Wiederherstellung erneut starten, falls sie noch nötig ist.',
      'restore-recovery-failed':
        'Eine frühere Wiederherstellung wurde unterbrochen, und Heimro konnte sie noch nicht zu Ende bringen. Erst danach kann eine neue beginnen. Unter „Home“ steht, was jetzt helfen kann. Hilft das nicht, den Support kontaktieren. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
      // Only a restore without existing data: the next one is a normal one, which keeps them. No unsaved photo
      // is open when this shows, but one can be by the time the user gets to the restart (#747).
      'data-not-missing':
        'Diese Wiederherstellung ist nur für den Fall gedacht, dass auf diesem Gerät keine Daten mehr da sind. Es können aber noch welche da sein. Damit sie nicht verloren gehen, hat Heimro nicht begonnen. Die Seite „Backup und Wiederherstellung“ neu öffnen und die Wiederherstellung dort erneut starten. Fehlt dort der Knopf „Backup wiederherstellen“ oder klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen: die App-Übersicht öffnen und Heimro nach oben wegwischen. Heimro wieder öffnen und es noch einmal versuchen. Hilft auch das nicht, den Support kontaktieren. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren.',
      'restart-required':
        'Ein früherer Zugriff auf die Daten wurde nicht sauber beendet. Bis zum Neustart kann Heimro nicht sicher auf die Daten zugreifen.',
      // If `data/` is really missing, the next start finds that, and the backup screen offers the restore
      // without existing data (#518). Only as possible: other states end here as well.
      'data-folder-unexpected':
        'Die Daten liegen auf diesem Gerät nicht so, wie Heimro sie erwartet. Damit nichts verloren geht, stellt Heimro so nichts wieder her. Fehlen die Daten ganz, kann Heimro nach einem Neustart vielleicht trotzdem ein Backup wiederherstellen. Dann steht auf dem Backup-Bildschirm der Knopf „Backup wiederherstellen“.',
      'restore-recovery-needed':
        'Auf diesem Gerät liegen noch Reste einer früheren Wiederherstellung. Heimro kümmert sich beim nächsten Start darum. Erst danach kann eine neue beginnen.',
      'restore-marker':
        'Auf diesem Gerät liegen noch Reste einer früheren Wiederherstellung. Heimro kümmert sich beim nächsten Start darum. Erst danach kann eine neue beginnen.',
      // Never that a restart solves it: nothing here can tell (ADR-0046, addendum on #351).
      'earlier-runtime':
        'Heimro kann nicht ausschließen, dass ein früherer Zugriff auf die Daten noch offen ist. Solange das so ist, stellt Heimro nichts wieder her.',
      'second-connection':
        'Heimro kann nicht ausschließen, dass ein früherer Zugriff auf die Daten noch offen ist. Solange das so ist, stellt Heimro nichts wieder her.',
      'check-stuck':
        'Ein Backup oder eine Wiederherstellung davor reagiert nicht mehr. Bis zum Neustart kann deshalb keine Wiederherstellung beginnen. War es eine Wiederherstellung, stellt Heimro beim Neustart fest, welche Daten gelten.',
      // It can be gone by now, or the look at it failed, so never that it is there.
      'leftover-stuck':
        'Von einer früheren Wiederherstellung können noch Reste auf diesem Gerät liegen, die Heimro nur beim Start wegräumen kann. Beim nächsten Start versucht Heimro das erneut.',
      'database-not-started': 'Heimro hat die Daten noch nicht geöffnet.',
      'data-folder-unknown':
        'Heimro konnte nicht prüfen, ob die Daten auf diesem Gerät so liegen, wie es für eine Wiederherstellung nötig ist.',
      'process-state-unknown':
        'Heimro konnte nicht prüfen, ob ein früherer Zugriff auf die Daten noch offen ist. Ohne diese Prüfung stellt Heimro nichts wieder her.',
      'cleanup-failed':
        'Vor einer Wiederherstellung räumt Heimro Reste früherer Vorgänge weg. Das hat nicht geklappt.',
    },
    // About this try only: a restore before it may have changed the data.
    untouched: 'Dieser Versuch hat an den Daten nichts geändert.',
    // Before `closeApp`. It promises nothing: some of these causes come back after a restart.
    retryFirst:
      'Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen, sicher ist das aber nicht.',
    // Not "save them first": some of these states refuse every save. The photo because
    // `check-stuck` is found before anyone asks for an unsaved one (#747), and because after a
    // reason with "Erneut versuchen" one can be taken before the restart (#758).
    unsavedInput:
      'Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen.',
    // The repair at the start can have finished the earlier restore, with the same backup.
    next: 'Danach die Wiederherstellung erneut starten, falls sie noch nötig ist.',
    // Android can keep the process of a closed app; restarting the phone ends it (ADR-0046 §5).
    ifAgain:
      'Kommt diese Meldung dann wieder, das Telefon neu starten. Hilft auch das nicht, den Support kontaktieren.',
  },
  // Shown once over the data after the repair of an interrupted restore (#305, ADR-0046 §6).
  repairResult: {
    restored: {
      title: 'Backup wiederhergestellt',
      message:
        'Heimro hat die unterbrochene Wiederherstellung zu Ende gebracht. Heimro zeigt jetzt die Daten aus dem Backup.',
    },
    undone: {
      title: 'Wiederherstellung rückgängig gemacht',
      message:
        'Eine Wiederherstellung wurde unterbrochen, und Heimro konnte die Daten aus dem Backup nicht übernehmen. Die bisherigen Daten sind wieder da: Es gilt der Stand von vor der Wiederherstellung. Um das Backup doch zu übernehmen, die Wiederherstellung erneut starten. Klappt es wieder nicht, ein anderes Backup verwenden.',
    },
    // The same, but a folder that was set aside may hold entries (ADR-0055, remaining risk 2).
    undoneEntriesAside: {
      title: 'Wiederherstellung rückgängig gemacht',
      message:
        'Eine Wiederherstellung wurde unterbrochen. Heimro zeigt jetzt den Stand von vor der Wiederherstellung. Einträge, die danach dazugekommen sind, können fehlen. Sie sind dann noch auf dem Gerät, in den älteren Daten auf dem Backup-Bildschirm. Diese Version von Heimro kann diese Daten nicht öffnen. Fehlt etwas, die älteren Daten nicht löschen und den Support kontaktieren.',
    },
    // Undone, and the restore had no data to replace, so none is back either (ADR-0057 §3).
    undoneNoEarlierData: {
      title: 'Wiederherstellung nicht abgeschlossen',
      message:
        'Eine Wiederherstellung wurde unterbrochen, bevor Heimro die Daten aus dem Backup übernehmen konnte. Heimro zeigt deshalb weiterhin keine Daten an. An den anderen Daten auf dem Gerät hat sich nichts geändert. Um das Backup zu übernehmen, die Wiederherstellung erneut starten.',
    },
    // The same, but what was set aside may hold entries (ADR-0057 §3, ADR-0055, remaining risk 2). That
    // can also be a folder an earlier repair set aside (`-unread`), so the text names both.
    undoneNoEarlierDataEntriesAside: {
      title: 'Wiederherstellung nicht abgeschlossen',
      message:
        'Eine Wiederherstellung wurde unterbrochen, bevor Heimro die Daten aus dem Backup übernehmen konnte. Heimro zeigt deshalb weiterhin keine Daten an. In Daten, die Heimro dabei oder früher beiseitegelegt hat, können neuere Einträge stehen. Sie sind noch auf dem Gerät, in den älteren Daten auf dem Backup-Bildschirm. Diese Version von Heimro kann diese Daten nicht öffnen. Die älteren Daten nicht löschen und den Support kontaktieren. Um das Backup zu übernehmen, die Wiederherstellung erneut starten.',
    },
    ok: 'OK',
  },
  // Shown once at a normal start after a restore was interrupted (ADR-0012 §5, ADR-0025 §4).
  restoreInterrupted: {
    unchanged: {
      title: 'Wiederherstellung wurde unterbrochen',
      message:
        'Die letzte Wiederherstellung aus einem Backup wurde nicht abgeschlossen, zum Beispiel weil Heimro beendet wurde. Die Daten sind unverändert: Es gilt der Stand von vor der Wiederherstellung. Um das Backup doch zu übernehmen, die Wiederherstellung erneut starten.',
    },
    // The restored data may hold entries, and it is set aside (ADR-0055, remaining risks 1 and 2).
    'entries-aside': {
      title: 'Wiederherstellung wurde unterbrochen',
      message:
        'Die letzte Wiederherstellung aus einem Backup wurde unterbrochen, zum Beispiel weil das Gerät ausgegangen ist. Heimro zeigt jetzt den Stand von vor der Wiederherstellung. Einträge, die danach dazugekommen sind, können fehlen. Sie sind dann noch auf dem Gerät, in den älteren Daten auf dem Backup-Bildschirm. Diese Version von Heimro kann diese Daten nicht öffnen. Fehlt etwas, die älteren Daten nicht löschen und den Support kontaktieren.',
    },
    // Restored data may be open, and `restore-staging/` may not be set aside yet (#524, #527). So nothing on
    // what is shown, and older data only as possible.
    unclear: {
      title: 'Wiederherstellung wurde unterbrochen',
      message:
        'Eine Wiederherstellung aus einem Backup wurde unterbrochen. Heimro kann nicht sicher sagen, ob die Daten aus diesem Backup übernommen wurden. Fehlen sie in Heimro, die Wiederherstellung erneut starten. Fehlen neuere Einträge, können sie noch auf dem Gerät sein, vielleicht in älteren Daten auf dem Backup-Bildschirm. Dann die älteren Daten und die App nicht löschen und den Support kontaktieren.',
    },
    // `entries-aside` once a later restore or repair may have changed the data (#367, #500): nothing on what
    // is shown.
    'earlier-entries-aside': {
      title: 'Frühere Wiederherstellung wurde unterbrochen',
      message:
        'Eine frühere Wiederherstellung aus einem Backup wurde unterbrochen. Heimro hat dabei Daten beiseitegelegt, in denen neuere Einträge stehen können. Sie sind noch auf dem Gerät, in den älteren Daten auf dem Backup-Bildschirm. Diese Version von Heimro kann diese Daten nicht öffnen. Fehlt etwas, die älteren Daten nicht löschen und den Support kontaktieren.',
    },
    ok: 'OK',
  },
  backupFailure: {
    notCreatedTitle: 'Backup nicht erstellt',
    failedTitle: 'Backup fehlgeschlagen',
    storageWithPreviousBackup:
      'Auf dem Gerät ist zu wenig Speicher frei. Für das Backup müssen mindestens {{megabytes}} MB frei sein. Fotos in der Galerie oder nicht mehr benötigte Apps löschen oder ein altes Backup löschen, das sicher nicht mehr gebraucht wird, und erneut versuchen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
    storageWithoutPreviousBackup:
      'Auf dem Gerät ist zu wenig Speicher frei. Für das Backup müssen mindestens {{megabytes}} MB frei sein. Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Heimro selbst und die Daten von Heimro dabei nicht löschen, sonst gehen die Daten verloren.',
    tooManyFiles:
      'Heimro hat {{files}} Fotos und Dokumente gespeichert, den Papierkorb eingeschlossen. Ein Backup fasst höchstens {{limit}}. Den Papierkorb leeren und erneut versuchen. Hilft das nicht, den Support kontaktieren.',
    tooManyMissingFiles:
      '{{missing}} Fotos und Dokumente fehlen auf dem Gerät. Ein Backup kann höchstens {{limit}} fehlende aufführen. Den Papierkorb leeren und erneut versuchen. Hilft das nicht, den Support kontaktieren.',
    listTooLarge:
      'Es sind zu viele Fotos und Dokumente gespeichert, um sie in einem Backup zusammenzufassen. Den Papierkorb leeren und erneut versuchen. Hilft das nicht, den Support kontaktieren.',
    fileChanged:
      'Eine Datei hat sich während des Backups geändert. Es wurde kein Backup gespeichert, die Daten sind unverändert. Erneut versuchen.',
    failed:
      'Beim Erstellen des Backups ist ein unerwarteter Fehler aufgetreten. Es wurde kein Backup gespeichert, die Daten sind unverändert. Erneut versuchen. Klappt es wieder nicht, den Support kontaktieren.',
    snapshotError:
      'Heimro konnte die Daten für das Backup nicht vorbereiten, weil das Gerät oder die App einen Fehler gemeldet hat. Es wurde kein Backup gespeichert, die Daten sind unverändert. Erneut versuchen. Klappt es wieder nicht, den Support kontaktieren.',
    snapshotTargetExists:
      'Heimro konnte die Daten für das Backup nicht vorbereiten, weil von einem früheren Backup noch Reste übrig waren. Es wurde kein Backup gespeichert, die Daten sind unverändert. Erneut versuchen. Klappt es wieder nicht, den Support kontaktieren.',
    snapshotNotClosed:
      'Heimro konnte die vorbereitete Kopie der Daten nicht abschließen. Es wurde kein Backup gespeichert, die Daten sind unverändert. Erneut versuchen. Klappt es wieder nicht, den Support kontaktieren.',
    snapshotTimeout:
      'Das Prüfen der Daten für das Backup hat zu lange gedauert. Es wurde kein Backup gespeichert, die Daten sind unverändert. Erneut versuchen.',
    snapshotDamaged:
      'Bei der Prüfung der Daten für das Backup sind Fehler aufgefallen. Die gespeicherten Daten könnten beschädigt sein, oder der Gerätespeicher hat sie kurzzeitig falsch gelesen. Es wurde kein Backup gespeichert, Heimro hat an den Daten nichts verändert. Die App nicht löschen und nicht neu installieren, sonst gehen die Daten verloren. Erneut versuchen. Klappt es wieder nicht, den Support kontaktieren.',
    action: {
      retry: 'Erneut versuchen',
      manageStorage: 'Speicher verwalten',
      // The one that `backup.offer` names right above, also after a restore. It asks first.
      deletePreviousBackup: 'Vorgeschlagenes Backup löschen',
      emptyTrash: 'Papierkorb leeren',
    },
  },
  // A restore that failed before the exchange (`restore-failure-message.ts`, #505). The lines in this
  // order: `what` or `safety`, `untouched`, `next`. After some failures of the safety backup the steps
  // with a restart come from `restoreStart` and `restoreEnd`.
  restoreFailure: {
    // Also true without any data on the device (ADR-0057), so never that the data is still there.
    untouched:
      'An den Daten in Heimro und an der gewählten Datei hat dieser Versuch nichts geändert.',
    what: {
      'not-recognized': 'Heimro hat in der gewählten Datei kein Backup von Heimro erkannt.',
      newer:
        'Das gewählte Backup stammt aus einer neueren Version von Heimro. Diese Version kann es nicht lesen.',
      newerVersion:
        'Das gewählte Backup stammt aus einer neueren Version von Heimro ({{version}}). Diese Version kann es nicht lesen.',
      // Never as certain: a passing read error of the device can look the same (ADR-0014 §7.7).
      corrupted:
        'Bei der Prüfung des gewählten Backups sind Fehler aufgefallen. Vielleicht ist es beschädigt oder unvollständig, vielleicht hat das Gerät es nur kurz falsch gelesen. Die Datei auf jeden Fall behalten.',
      'not-checked':
        'Heimro konnte das gewählte Backup nicht öffnen und prüfen. Vielleicht liegt das am Gerät, vielleicht ist das Backup beschädigt. Die Datei auf jeden Fall behalten.',
      migration:
        'Heimro konnte das gewählte Backup nicht an diese Version von Heimro anpassen. Die Datei auf jeden Fall behalten.',
      check:
        'Heimro konnte die Prüfung des gewählten Backups auf diesem Gerät nicht zu Ende bringen. Dass mit dem Backup etwas nicht stimmt, heißt das nicht.',
      'picked-file': 'Heimro konnte die gewählte Datei nicht lesen.',
      // One of the lists on the backup screen (#723).
      'listed-backup': 'Heimro konnte das gewählte Backup nicht lesen.',
      device: 'Heimro konnte die Wiederherstellung auf diesem Gerät nicht vorbereiten.',
      marker:
        'Heimro konnte auf diesem Gerät nicht damit beginnen, die Daten aus dem Backup zu übernehmen.',
      storage:
        'Auf dem Gerät ist zu wenig Speicher frei. Für die Wiederherstellung müssen mindestens {{megabytes}} MB frei sein.',
      // Enough was free at first, or only a part of what is needed is known.
      storageRanOut:
        'Während der Wiederherstellung wurde der Speicher auf dem Gerät knapp. Mindestens {{megabytes}} MB müssen frei sein, besser deutlich mehr.',
    },
    next: {
      pickFile:
        'Eine andere Datei wählen. Backups, die Heimro teilt, heißen zum Beispiel „Heimro-Backup“ mit dem Datum und enden auf „.zip“. Ein entpacktes und neu gepacktes Backup erkennt Heimro nicht. Die bisher gewählte Datei behalten, falls sie doch ein Backup ist.',
      update:
        'Heimro aktualisieren und danach die Wiederherstellung erneut starten. Dafür nur das Update installieren und Heimro nicht löschen, sonst gehen die Daten verloren. Gibt es noch kein Update, eine andere Datei wählen oder den Support kontaktieren.',
      retry: 'Erneut versuchen. Klappt es wieder nicht, nennt Heimro weitere Schritte.',
      retryOrCopy:
        'Erneut versuchen. Klappt es wieder nicht, eine andere Kopie des Backups wählen.',
      updateOrRetry:
        'Gibt es ein Update für Heimro, es installieren und danach die Wiederherstellung erneut starten. Sonst erneut versuchen. Klappt es wieder nicht, den Support kontaktieren. Heimro nicht löschen, sonst gehen die Daten verloren.',
      copyOrUpdate:
        'Es hat wieder nicht geklappt. Eine andere Kopie des Backups wählen. Oder Heimro aktualisieren, falls es ein Update gibt, sonst erneut versuchen. Hilft das nicht, den Support kontaktieren. Heimro nicht löschen, sonst gehen die Daten verloren.',
      pickAgain:
        'Die Datei erneut wählen. Oder erneut versuchen, ohne sie neu zu wählen. Klappt es wieder nicht, nennt Heimro weitere Schritte.',
      listFirst:
        'In der Liste nachsehen, ob das Backup dort noch steht, und es wiederherstellen. Oder gleich erneut versuchen. Klappt es wieder nicht, nennt Heimro weitere Schritte.',
      // The file dialog is for a copy the user shared before; the lists never show one.
      listAgain:
        'Es hat wieder nicht geklappt. In der Liste nachsehen, ob das Backup dort noch steht. Liegt eine Kopie davon an einem anderen Ort, auf dem Backup-Bildschirm auf „Backup wiederherstellen“ tippen und sie wählen. Sonst erneut versuchen. Hilft das nicht, den Support kontaktieren.',
      copyFirst:
        'Es hat wieder nicht geklappt. Eine andere Kopie des Backups wählen. Gibt es keine, erneut versuchen. Hilft das nicht, den Support kontaktieren.',
      copyLast:
        'Es hat wieder nicht geklappt. Erneut versuchen. Hilft das nicht, den Support kontaktieren. Auch eine andere Kopie des Backups lässt sich wählen.',
      retryOrSupport:
        'Es hat wieder nicht geklappt. Erneut versuchen. Hilft das nicht, den Support kontaktieren.',
      retryLater:
        'Erneut versuchen. Klappt es wieder nicht, andere Apps schließen, etwas warten und es noch einmal versuchen.',
      freeStorage:
        'Ist auf dem Gerät wenig Speicher frei, zuerst Speicher freigeben: Fotos in der Galerie oder nicht mehr benötigte Apps löschen, aber nicht Heimro oder die Daten von Heimro.',
      // A backup or folder there can be the last copy of the data, so only with a condition.
      storage:
        'Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Oder auf „Weiter“ tippen und auf dem Backup-Bildschirm beiseitegelegte Daten und Backups löschen, aber nur, was sicher nicht mehr gebraucht wird. Danach die Wiederherstellung erneut starten. Das gewählte Backup behalten.',
      // Instead of it where the app found no data (ADR-0057): each of them may be the last copy (#726).
      storageWithoutData:
        'Fotos in der Galerie oder nicht mehr benötigte Apps löschen und erneut versuchen. Die beiseitegelegten Daten und die Backups auf dem Backup-Bildschirm nicht löschen: Jedes davon kann die letzte Kopie der Daten sein. Auch das gewählte Backup behalten.',
    },
    keepApp:
      'Die App nicht löschen und nicht neu installieren, auch nicht ihre Daten in den Einstellungen des Geräts löschen, sonst gehen die Daten verloren.',
    // The backup of the data that is there now (R8). Never that the picked backup is the cause.
    safety: {
      notSaved:
        'Vor einer Wiederherstellung sichert Heimro die jetzigen Daten. Das hat nicht geklappt, deshalb hat Heimro das gewählte Backup nicht wiederhergestellt. Mit dem Backup selbst hat das nichts zu tun.',
      error: 'Beim Sichern ist auf diesem Gerät ein Fehler aufgetreten.',
      storedFiles:
        'Mindestens ein Foto oder Dokument in Heimro ließ sich auf diesem Gerät nicht lesen.',
      database: 'Die jetzigen Daten ließen sich auf diesem Gerät nicht öffnen.',
      timeout: 'Die Prüfung der jetzigen Daten hat zu lange gedauert.',
      // Evidence, no proof (ADR-0013 §3).
      damaged:
        'Bei der Prüfung der jetzigen Daten sind Fehler aufgefallen. Vielleicht hat das Gerät sie nur kurz falsch gelesen.',
      // Without open data there is no trash to empty.
      tooLarge: 'Die jetzigen Daten sind zu umfangreich für ein Backup. Den Support kontaktieren.',
      tooManyMissing:
        'Von den jetzigen Fotos und Dokumenten fehlen auf diesem Gerät zu viele Dateien für ein Backup. Den Support kontaktieren.',
      afterRestart:
        'Danach die Wiederherstellung mit demselben Backup erneut starten. Lassen sich die Daten auch dann nicht lesen, kann Heimro anbieten, sie als Ordner auf diesem Gerät zu behalten und das Backup trotzdem wiederherzustellen. Hilft auch das nicht, den Support kontaktieren.',
    },
    action: {
      retry: 'Erneut versuchen',
      'pick-again': 'Datei erneut wählen',
      'pick-other-copy': 'Andere Kopie wählen',
      'pick-other-file': 'Andere Datei wählen',
      'pick-from-list': 'Zur Liste der Backups',
      'update-app': 'Heimro aktualisieren',
      'manage-storage': 'Speicher verwalten',
      // Leads to `backup.offer` on the backup screen; deletes nothing yet.
      'delete-previous-backup': 'Altes Backup zum Löschen auswählen',
      'empty-trash': 'Papierkorb leeren',
      'share-backups': 'Backups teilen',
      'share-support-data': 'Daten für den Support teilen',
      'contact-support': 'Support kontaktieren',
      continue: 'Weiter',
    },
  },
  // A backup file for a restore could not be fetched with the system's file dialog (#510).
  backupFilePick: {
    title: 'Datei nicht geladen',
    noPicker:
      'Heimro konnte die Dateiauswahl nicht öffnen, weil auf diesem Gerät keine App dafür aktiv ist. In den Einstellungen des Geräts nachsehen, ob die App „Dateien“ deaktiviert ist, und sie aktivieren. Dann die Datei erneut wählen.',
    busy: 'Die Dateiauswahl ist noch offen oder schließt sich gerade. Einen Moment warten, dann die Datei erneut wählen.',
    unreadable:
      'Heimro konnte die gewählte Datei nicht laden. Vielleicht liegt sie nur in einem Online-Speicher, zum Beispiel iCloud oder Google Drive, und das Gerät ist gerade offline. Das Gerät mit dem Internet verbinden oder die Datei zuerst auf dem Gerät speichern, dann erneut wählen. Oder eine andere Kopie des Backups wählen.',
    storageFull:
      'Auf dem Gerät ist zu wenig Speicher frei, um die gewählte Datei zu laden. Fotos in der Galerie oder nicht mehr benötigte Apps löschen, dann die Datei erneut wählen. Heimro selbst, die Daten von Heimro und die Backups dabei nicht löschen, sonst können die Daten verloren gehen.',
    failed:
      'Beim Laden der Datei ist ein unerwarteter Fehler aufgetreten. Die Daten in Heimro sind unverändert. Die Datei erneut wählen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
    action: {
      pickAgain: 'Datei erneut wählen',
      manageStorage: 'Speicher verwalten',
    },
  },
  // The trash screen (#189): one row per trash group, named by its root, with what went along
  // (`cascadeDelete.count`). `named` takes the item's name as typed by the user.
  trash: {
    title: 'Papierkorb',
    named: '{{kind}} {{name}}',
    photo: 'Foto vom {{date}}, {{stage}}',
    photoUndated: 'Foto, {{stage}}',
    // What a screen reader says for a row with items that went along.
    rowLabel: '{{title}}, {{contents}}',
    emptyTitle: 'Der Papierkorb ist leer',
    empty: 'Was gelöscht wird, kommt zuerst hierher. Gerade liegt nichts im Papierkorb.',
    // The kind of a group's root, one per table.
    kind: {
      property: 'Zuhause',
      floor: 'Geschoss',
      room: 'Raum',
      wall: 'Wand',
      photo: 'Foto',
      material: 'Material',
      device: 'Gerät',
      document: 'Dokument',
      reminder: 'Erinnerung',
      event: 'Ereignis',
      contact: 'Kontakt',
      annotation: 'Einzeichnung',
      measurement: 'Maß',
      calibration: 'Kalibrierung',
      photoAlignment: 'Ausrichtung zweier Fotos',
      eventPhoto: 'Verknüpfung eines Ereignisses mit einem Foto',
      eventMaterial: 'Verknüpfung eines Ereignisses mit einem Material',
      eventDocument: 'Verknüpfung eines Ereignisses mit einem Dokument',
      setting: 'Einstellung',
    },
  },
  // The calm note after a purge left files on the device (ADR-0026 §4, #167): no error, nothing
  // to do. Shown after "Endgültig löschen", and once in the trash or the More tab after the
  // automatic purge. Never a path or an ID.
  keptFiles: {
    note_one:
      '{{number}} Datei bleibt vorerst auf dem Gerät, deine Einträge sind gelöscht. Es ist nichts zu tun.',
    note_other:
      '{{number}} Dateien bleiben vorerst auf dem Gerät, deine Einträge sind gelöscht. Es ist nichts zu tun.',
  },
  // "Endgültig löschen" of one trash group (ADR-0026 §1–§3, #165). Never a fixed date of final
  // deletion: a group can stay longer (clock guard, a block, an app not opened).
  trashPurge: {
    // Shown with each group in the trash: its root's deleted_at plus 30 days.
    earliest: 'Wird frühestens am {{date}} endgültig gelöscht',
    purgeGroup: 'Endgültig löschen',
    confirmTitle: 'Endgültig löschen?',
    // Always names the photos and documents, also when there are none (ADR-0026 §3).
    confirmMessage:
      'Der Eintrag wird mit {{photos}} und {{documents}} endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten ihn noch. Auch ältere Datenbestände auf diesem Gerät können ihn noch enthalten.',
    // A Photo or Document root names itself and only other photos or documents that are not
    // zero (#178).
    confirmPhoto:
      'Dieses Foto wird endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    confirmPhotoWith:
      'Dieses Foto wird mit {{items}} endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    confirmDocument:
      'Dieses Dokument wird endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    confirmDocumentWith:
      'Dieses Dokument wird mit {{items}} endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    joinTwo: '{{first}} und {{second}}',
    count: {
      photo_one: '{{number}} Foto',
      photo_other: '{{number}} Fotos',
      document_one: '{{number}} Dokument',
      // Dative after "mit" in confirmMessage.
      document_other: '{{number}} Dokumenten',
      otherPhoto_one: '{{number}} weiteren Foto',
      otherPhoto_other: '{{number}} weiteren Fotos',
      otherDocument_one: '{{number}} weiteren Dokument',
      otherDocument_other: '{{number}} weiteren Dokumenten',
    },
    // The button of a trash row; a screen reader also hears which group it deletes.
    purgeGroupLabel: '{{title}} endgültig löschen',
    // Replaces `dataAccess.error.notSavedTitle`: nothing was deleted, the group is still there.
    failedTitle: 'Nicht endgültig gelöscht',
    // Replaces `dataAccess.error.maybeSavedTitle` when the COMMIT of the purge reported an error.
    maybePurgedTitle: 'Endgültiges Löschen nicht bestätigt',
    writeFailed:
      'Beim endgültigen Löschen hat das Gerät einen Fehler gemeldet. Der Eintrag liegt unverändert im Papierkorb. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
    commitUncertain:
      'Beim Abschließen des endgültigen Löschens hat das Gerät einen Fehler gemeldet. Der Eintrag ist vielleicht trotzdem gelöscht. Neu laden und prüfen, ob er noch im Papierkorb liegt. Ist er noch da, erneut endgültig löschen.',
    writesBlocked:
      'Gerade stellt Heimro Daten aus einem Backup wieder her oder schreibt die Daten für den Support. Solange das läuft, ändert Heimro keine Daten. Der Eintrag liegt unverändert im Papierkorb. Warten, bis der Vorgang abgeschlossen ist, dann erneut versuchen.',
    // The group is no longer in the trash as listed (restored, purged, or changed meanwhile).
    notInTrash:
      'Der Eintrag liegt nicht mehr so im Papierkorb, wie er angezeigt wurde. Es wurde nichts gelöscht. Neu laden, um den aktuellen Stand zu sehen.',
    // The database is not open normally (safe mode, or closed after an error). It says nothing about
    // the item: the start may have failed after the data were replaced (#355).
    notNormalMode:
      'Heimro kann die Daten gerade nicht ändern. Es wurde nichts gelöscht. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen, wieder öffnen und erneut versuchen.',
    // The data were replaced after the confirmation was shown (#354). It says nothing about the
    // item: the new data may hold it or not.
    dataReplaced:
      'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Es wurde nichts gelöscht. Den Papierkorb neu öffnen und nachsehen, was jetzt darin liegt.',
    // `restore.json` or `restore-rollback.json` exists: a restore is not finished.
    restorePending:
      'Eine Wiederherstellung aus einem Backup ist noch nicht abgeschlossen. Solange ändert Heimro keine Daten. Der Eintrag liegt unverändert im Papierkorb. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen, wieder öffnen und erneut versuchen.',
    checkFailed:
      'Heimro konnte nicht prüfen, ob gerade Daten geändert werden dürfen. Der Eintrag liegt unverändert im Papierkorb. Erneut versuchen.',
    // The dialog of ADR-0026 §2 "Blocks": names the other item in words, never by table or ID,
    // and never offers to delete it for good.
    blockedTitle: 'Noch nicht endgültig löschbar',
    blockedByTrashed:
      'Ein anderer Eintrag im Papierkorb hängt noch an diesem: {{item}} im Papierkorb vom {{deletedOn}}. Er wird frühestens am {{earliest}} endgültig gelöscht. Danach lässt sich dieser Eintrag endgültig löschen. Es wurde nichts gelöscht.',
    blockedByTrashedUndated:
      'Ein anderer Eintrag im Papierkorb hängt noch an diesem: {{item}} im Papierkorb. Erst wenn er endgültig gelöscht ist, lässt sich dieser Eintrag endgültig löschen. Es wurde nichts gelöscht.',
    blockedByActive:
      'Ein anderer Eintrag, der nicht im Papierkorb liegt, hängt noch an diesem: {{item}}. Den Eintrag öffnen und ihm einen anderen Ort zuweisen, dann erneut versuchen. Es wurde nichts gelöscht.',
    // The other item in words, by its kind.
    item: {
      property: 'ein Zuhause',
      floor: 'ein Geschoss',
      room: 'ein Raum',
      wall: 'eine Wand',
      photo: 'ein Foto',
      material: 'ein Material',
      device: 'ein Gerät',
      document: 'ein Dokument',
      reminder: 'eine Erinnerung',
      event: 'ein Ereignis',
      contact: 'ein Kontakt',
      annotation: 'eine Einzeichnung',
      measurement: 'ein Maß',
      calibration: 'eine Kalibrierung',
      photoAlignment: 'eine Ausrichtung zweier Fotos',
      eventPhoto: 'die Verknüpfung eines Ereignisses mit einem Foto',
      eventMaterial: 'die Verknüpfung eines Ereignisses mit einem Material',
      eventDocument: 'die Verknüpfung eines Ereignisses mit einem Dokument',
      setting: 'eine Einstellung',
    },
    action: {
      cancel: 'Abbrechen',
      purge: 'Endgültig löschen',
      close: 'Schließen',
      openInTrash: 'Im Papierkorb öffnen',
      open: 'Öffnen',
    },
  },
  // "Wiederherstellen" of one trash group (ADR-0026 §6, #191). Names items in words, never by
  // table, column or ID. `title` and `blocker` are group names as in the trash list.
  restoreGroup: {
    button: 'Wiederherstellen',
    // The button of a trash row; a screen reader also hears which group it restores.
    buttonLabel: '{{title}} wiederherstellen',
    // Stands in for a group name the list does not show (it could not be read).
    thisItem: 'Dieser Eintrag',
    failedTitle: 'Nicht wiederhergestellt',
    // Replaces `dataAccess.error.maybeSavedTitle` when the COMMIT of the restore reported an error.
    maybeRestoredTitle: 'Wiederherstellen nicht bestätigt',
    writeFailed:
      'Beim Wiederherstellen hat das Gerät einen Fehler gemeldet. Der Eintrag liegt unverändert im Papierkorb. Erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
    commitUncertain:
      'Beim Abschließen des Wiederherstellens hat das Gerät einen Fehler gemeldet. Der Eintrag ist vielleicht trotzdem wiederhergestellt. Neu laden und prüfen, ob er noch im Papierkorb liegt. Ist er noch da, erneut wiederherstellen.',
    writesBlocked:
      'Gerade stellt Heimro Daten aus einem Backup wieder her oder schreibt die Daten für den Support. Solange das läuft, ändert Heimro keine Daten. Der Eintrag liegt unverändert im Papierkorb. Warten, bis der Vorgang abgeschlossen ist, dann erneut versuchen.',
    // The group is no longer in the trash as listed (restored or deleted for good meanwhile).
    notInTrash:
      'Der Eintrag liegt nicht mehr so im Papierkorb, wie er angezeigt wurde. Er wurde inzwischen wiederhergestellt oder endgültig gelöscht. Neu laden, um den aktuellen Stand zu sehen.',
    // `restore-blocked` by a row in another trash group that the list shows.
    blockedByTrashed:
      '{{title}} hängt an {{blocker}}, und {{blocker}} liegt selbst im Papierkorb. Erst wenn {{blocker}} wiederhergestellt ist, kann der Eintrag zurück. Es wurde nichts verändert.',
    // `restore-blocked` by a trashed row whose group has no root, so it cannot be restored here.
    blockedByTrashedUnlisted:
      '{{title}} hängt an einem Eintrag, der selbst im Papierkorb liegt: {{item}}. Solange das so ist, kann der Eintrag nicht zurück. Es wurde nichts verändert.',
    // `restore-blocked` by an active row with the same key (one calibration per photo …).
    blockedByActive:
      '{{title}} kann nicht zurück, weil an derselben Stelle schon ein Eintrag aktiv ist: {{item}}. Es kann nur einen davon geben. Es wurde nichts verändert.',
    restoreFirstTitle: '{{blocker}} wiederherstellen?',
    restoreFirstMessage:
      '{{blocker}} kommt zuerst aus dem Papierkorb zurück. Danach versucht Heimro erneut, den Eintrag wiederherzustellen.',
    // The calm note after a restore that cleared assignments: what is now without Room, Wall or
    // home (`items`: "2 Fotos", or the group's name), then where that lies.
    cleared: {
      room_one: '{{items}} ist jetzt ohne Raum.',
      room_other: '{{items}} sind jetzt ohne Raum.',
      wall_one: '{{items}} ist jetzt ohne Wand.',
      wall_other: '{{items}} sind jetzt ohne Wand.',
      property_one: '{{items}} ist jetzt ohne Zuhause.',
      property_other: '{{items}} sind jetzt ohne Zuhause.',
      other_one: '{{items}} ist jetzt ohne Zuordnung.',
      other_other: '{{items}} sind jetzt ohne Zuordnung.',
      // A contact without its home is shown for every home (ADR-0026 §6).
      contactProperty_one: '{{items}} gehört jetzt zu keinem Zuhause mehr und gilt für alle.',
      contactProperty_other: '{{items}} gehören jetzt zu keinem Zuhause mehr und gelten für alle.',
    },
    clearedWhere: {
      room: 'Der Raum liegt im Papierkorb bei {{group}}.',
      wall: 'Die Wand liegt im Papierkorb bei {{group}}.',
      property: 'Das Zuhause liegt im Papierkorb bei {{group}}.',
      other: 'Die Zuordnung liegt im Papierkorb bei {{group}}.',
    },
    clearedWhereUnnamed: {
      room: 'Der Raum liegt im Papierkorb.',
      wall: 'Die Wand liegt im Papierkorb.',
      property: 'Das Zuhause liegt im Papierkorb.',
      other: 'Die Zuordnung liegt im Papierkorb.',
    },
    count: {
      other_one: '{{number}} Eintrag',
      other_other: '{{number}} Einträge',
    },
    action: {
      cancel: 'Abbrechen',
      close: 'Schließen',
      open: 'Öffnen',
      restore: 'Wiederherstellen',
      restoreFirst: 'Zuerst {{blocker}} wiederherstellen',
    },
  },
  // "Papierkorb leeren" (ADR-0026 §3, #166): every group in the trash, each deleted for good on
  // its own. The blocked dialog reuses `trashPurge.blocked*` with the group's name as its title.
  trashEmpty: {
    button: 'Papierkorb leeren',
    confirmTitle: 'Papierkorb leeren?',
    // Always names the photos and documents of the whole trash, also when there are none.
    confirmMessage:
      'Alles im Papierkorb wird mit {{photos}} und {{documents}} endgültig gelöscht. Das lässt sich nicht rückgängig machen. Backups, die vorher erstellt wurden, enthalten es noch. Auch ältere Datenbestände auf diesem Gerät können es noch enthalten.',
    // Shown while the run is going; `pass` counts from 1.
    progress:
      'Papierkorb wird geleert. Durchgang {{pass}}: {{tried}} von {{total}} Einträgen geprüft, {{purged}} endgültig gelöscht.',
    // Title of the blocked dialog of one group that stays: its name as in the trash list.
    blockedTitle: '{{title}} bleibt im Papierkorb',
    failedTitle: 'Papierkorb nicht vollständig geleert',
    // Also a group that changed after the confirmation, which is left in the trash. After a failed
    // commit it is not certain whether a group is still there, so the text claims no more.
    someFailed_one:
      '{{number}} Eintrag ließ sich nicht endgültig löschen oder hat sich seit der Bestätigung geändert. Was endgültig gelöscht ist, bleibt gelöscht. Neu laden, um zu sehen, was noch im Papierkorb liegt, dann erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
    someFailed_other:
      '{{number}} Einträge ließen sich nicht endgültig löschen oder haben sich seit der Bestätigung geändert. Was endgültig gelöscht ist, bleibt gelöscht. Neu laden, um zu sehen, was noch im Papierkorb liegt, dann erneut versuchen. Klappt es wieder nicht, kann ein Neustart von Heimro helfen. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen.',
    // A rollback failed: the connection is closed until the app restarts, and the last group's
    // state is not certain.
    stopped:
      'Beim Leeren des Papierkorbs hat das Gerät einen Fehler gemeldet. Was endgültig gelöscht ist, bleibt gelöscht. Bis zum Neustart ändert Heimro keine Daten. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen und wieder öffnen, im Papierkorb nachsehen, was noch darin liegt, und erneut versuchen.',
    // The run ended with an error before it went through every group.
    runFailed:
      'Beim Leeren des Papierkorbs ist ein Fehler aufgetreten. Was endgültig gelöscht ist, bleibt gelöscht, alles andere liegt unverändert im Papierkorb. Neu laden und erneut versuchen.',
    // Says nothing about the trash, as `trashPurge.notNormalMode` (#355).
    notNormalMode:
      'Heimro kann die Daten gerade nicht ändern. Es wurde nichts gelöscht. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen, wieder öffnen und erneut versuchen.',
    // The data were replaced after the confirmation was shown (#354): nothing was deleted at all.
    notEmptiedTitle: 'Papierkorb nicht geleert',
    dataReplaced:
      'Heimro hat die Daten inzwischen neu geladen, zum Beispiel aus einem Backup. Es wurde nichts gelöscht. Den Papierkorb neu öffnen und nachsehen, was jetzt darin liegt.',
    restorePending:
      'Eine Wiederherstellung aus einem Backup ist noch nicht abgeschlossen. Solange ändert Heimro keine Daten. Der Papierkorb ist unverändert. Nicht gespeicherte Eingaben gehen beim Schließen von Heimro verloren, vielleicht auch ein gerade aufgenommenes Foto. Wichtiges deshalb vorher an einem anderen Ort notieren und ein fehlendes Foto danach neu aufnehmen. Dann Heimro ganz schließen, wieder öffnen und erneut versuchen.',
    checkFailed:
      'Heimro konnte nicht prüfen, ob gerade Daten geändert werden dürfen. Der Papierkorb ist unverändert. Erneut versuchen.',
    readFailed:
      'Heimro konnte den Papierkorb nicht lesen. Es wurde nichts gelöscht. Erneut versuchen.',
    action: {
      empty: 'Papierkorb leeren',
      reload: 'Neu laden',
    },
  },
} as const;
