---
title: 'MHT: An open, browser-based framework for cross-domain gesture transduction in augmented musical performance'
tags:
  - JavaScript
  - Web Audio
  - gesture tracking
  - multimodal interaction
  - augmented instruments
  - electromyography
  - Max/MSP
authors:
  - name: Roberto Maria Mongardini
    affiliation: 1
affiliations:
  - name: Conservatorio di Musica "Agostino Steffani", Castelfranco Veneto, Italy
    index: 1
date: 4 December 2026
bibliography: paper.bib
---

# Summary

Musicians who extend their instruments with live electronics often control the electronic sound with their own body: the position of a hand, the rotation of the forearm, the contraction of a muscle, or the sound they are playing. The Multimodal Holistic Tracker (MHT) is a framework that captures these gestures through several kinds of sensors at once and turns them into control data for sound software. It runs in a standard web browser and treats a gesture as the joint state of three domains: **kinematic** (camera-based body and hand tracking, inertial sensors, a planar LiDAR), **physiological** (surface electromyography and force myography of the forearm) and **acoustic** (the sound captured by a microphone). Instead of raw sensor readings, MHT outputs ready-to-use values between 0 and 1 (anatomical degrees of freedom normalised to the performer's body, calibrated muscle activation, audio descriptors) together with cross-modal descriptors that relate the domains to each other. All values are sent to Max/MSP through a local bridge, logged frame by frame, and can also drive a small audio engine built into the page.

# Statement of need

Gesture tracking for live electronics is usually additive: cameras, inertial sensors, muscle sensors and microphones are streamed as independent raw channels and combined only in the musical mapping [@wanderley2000trends; @miranda2006new]. Each piece, performer and set-up then requires its own scaling: image coordinates depend on camera distance and body size, inertial angles on the orientation of the room, muscle signals on electrode placement and on the individual performer. MHT addresses composers, performers and researchers in music technology who need multimodal gesture data that can be reused across performers and set-ups. It reduces body and hand landmarks to anatomical degrees of freedom (joint angles, forearm pronation/supination from the palm normal, finger opening relative to palm size, hand position relative to arm length and trunk height), calibrates muscle signals between rest and maximum contraction, and computes cross-modal descriptors before the mapping. Because it relies only on web platform APIs, it works with devices musicians already own (laptop cameras, phones, smart rings) and with laboratory sensors through the same pipeline, without drivers or native installation.

# State of the field

Markerless pose and hand estimation [@lugaresi2019mediapipe; @zhang2020mediapipehands] has made camera-based control of sound widely accessible, and wearable inertial and muscle sensors have a long tradition in musical interaction [@tanaka2000musical; @donnarumma2011xth; @medeiros2014review]; Tanaka and Knapp combined electromyography with position sensing early on [@tanaka2002multimodal]. Existing tools typically cover one modality, expose raw coordinates or raw sensor values, or require native applications and device-specific drivers. MHT was built as a new framework rather than as an extension of an existing tool because its central requirement — processing each domain on its own terms and relating the domains before the mapping, in one browser page that accepts heterogeneous consumer and laboratory devices — cuts across the scope of single-modality trackers and sensor-specific toolkits.

# Software design

![The three-domain model of MHT: acquisition, domain-specific processing, cross-modal descriptors computed upstream of the musical mapping, and output.](mht_model.png)

MHT is a single web application (`tracker.html`) that uses WebAssembly for the MediaPipe pose, hand and face landmarkers, Web Bluetooth and Web Serial for wearables and USB sensors, and Web Audio (`AnalyserNode`, `AudioWorklet`) for audio analysis. Each domain has its own processing stage. Kinematic values are expressed as angles or as ratios between body segments, so that they do not depend on body size or camera distance; with a Luxonis OAK camera, joint angles are computed in 3D from stereo depth, and inertial orientation is corrected through the camera when the open hand is held still. Muscle signals from a MyoWare EMG sensor or a 12-channel Hall-effect force-myography armband are filtered, calibrated and summarised (activation, co-contraction, direction of muscle work); short armband gestures can be trained and recognised. A planar RPLIDAR reports contacts of hands on a surface or feet on a platform. The cross-modal descriptors — Kinetic Effort, Action–Sound Coupling (a centred correlation between movement speed and sound energy), Timbral Effort, Spatial Intention and multi-gyroscope joint kinematics — are computed from these processed streams.

A Node.js bridge serves the page on `localhost` and forwards every value to Max/MSP as plain messages; a routing table lets users rename or mute each message. A Max package provides an `[mht]` object and browser-free counterparts of parts of the pipeline (a Python camera engine, serial and LiDAR readers). Formulas implemented both in the browser and in the Max package are checked against each other by automated tests, together with the built-in audio engine. The main design trade-off is the choice of the browser: it removes installation and driver issues and makes the tool portable across devices, at the cost of depending on Chromium for Web Bluetooth and Web Serial and of the frame rate available to WebAssembly inference.

# Research impact statement

MHT has been used in the composition and premiere of *Trancept*, for conductor, string sextet and live electronics (2025), in which the conductor shapes the ensemble's sound through hand position and rotation, muscle contraction and inertial data, while the sextet's own sound re-enters the processing as a control source. It has also been used in *Superficiale*, for baritone saxophone and a sensor-augmented stone table. A validation study with six performers, which compares the real-time measurements of MHT with an independent offline video analysis and examines the gesture–muscle–sound chain, is described in a manuscript in preparation.

# AI usage disclosure

[TODO — to be completed and confirmed by the author before submission.] Generative AI (Claude, Anthropic, used through Claude Code) assisted with parts of the implementation, refactoring and test scripts, with the preparation of this public release and its documentation, and with drafting and editing this paper. The author designed the system and its model, made the core design decisions, and reviewed, edited and validated all AI-assisted code and text.

# Acknowledgements

[TODO: funding, doctoral programme and supervisors, if applicable.]

# References
